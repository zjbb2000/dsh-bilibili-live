/**
 * dsh-bili-live · Host half — M1
 *
 * 职责：
 *   1. 取流（app-room 优先 → web 兜底），如实回报实际 qn / codec / 封装；
 *   2. HLS 清单重写：把分片地址换成经本机代理的地址；
 *   3. Range 媒体代理：只放行 B 站域，按通道注入不同请求头；
 *   4. 投放 hls.js：client-modules 的 ./assets/* 只认图片扩展名，.js 必然 404，故自建路由。
 *
 * M0 已实测并固定（见 dsh-bili-live-plan.md §1，勿重新论证）：
 *   - installed bundle 的 client 半没有 host.call / harness → Client↔Host 只有 HTTP；
 *   - package.json 必须导出 "./package.json"；
 *   - 验证 client 是否加载只能查 slot occupants，curl 打 /plugins 是 401 假象。
 */

import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  QN_LABEL,
  fetchRoomInfo,
  fetchUpstream,
  resolveStream,
  rewriteManifest,
} from './bili.js'

export const name = 'dsh-bili-live'

/**
 * 令牌落盘位置：`$DSH_HOME/storages/dsh-bili-live/api-token`。
 *
 * 用 DSH_HOME 而不是包目录 —— 包是被 link 进 profile 的源码目录，
 * 往里写状态文件会污染 git 工作区。
 */
function tokenPath() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'storages', 'dsh-bili-live', 'api-token')
}

/** 读取已有令牌；没有就生成一个并落盘（0600）。读失败则退回内存令牌，不阻塞插件加载。 */
async function loadOrCreateToken() {
  const file = tokenPath()
  try {
    const existing = (await readFile(file, 'utf8')).trim()
    if (/^[0-9a-f]{32}$/.test(existing)) return existing
  } catch {
    // 首次运行或文件不可读，往下生成
  }
  const fresh = randomBytes(16).toString('hex')
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, fresh + '\n', { mode: 0o600 })
  } catch (e) {
    console.warn('[dsh-bili-live] 令牌无法落盘，本次使用进程内令牌：' + (e && e.message))
  }
  return fresh
}

/** webServer 提供 HTTP 路由能力。 */
export const inject = ['webServer']

const PREFIX = '/bili-live-api'
const HERE = dirname(fileURLToPath(import.meta.url))
const HLS_ASSET_PATH = join(HERE, 'assets', 'hls.min.js')

/** 统一 JSON 响应。 */
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function b64u(input) {
  return Buffer.from(input, 'utf8').toString('base64url')
}

function unb64u(input) {
  return Buffer.from(String(input || ''), 'base64url').toString('utf8')
}

function badRoom(roomId) {
  return !/^\d{1,12}$/.test(roomId)
}

export async function apply(ctx) {
  /**
   * 令牌：**必须跨 Host 重启保持稳定**，否则每次改插件/重装都会让所有已打开的页面失效。
   *
   * 之前的实现是每进程 `randomBytes()` —— 后果是"重装插件后用户点播放，
   * 界面停在『令牌无效，请刷新页面』"，而用户并不知道自己需要刷新。
   * 现在令牌落盘到 profile 目录，重启后仍是同一个值。
   *
   * 安全边界没有变化：令牌只经 index injection 下发到页面，
   * 本机其它进程拿不到；磁盘上文件权限 0600。
   */
  const token = await loadOrCreateToken()

  ctx.effect(() => ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: '__DSH_BILI_LIVE__', value: { token, prefix: PREFIX } })
  }))

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: PREFIX,
      resource: async (request) => {
        const url = new URL(request.url)
        const route = url.pathname.slice(PREFIX.length) || '/'
        const given = url.searchParams.get('t') || request.headers.get('x-bili-live-token') || ''

        // ── 健康检查：不校验令牌，便于排查（不返回任何凭据或流地址）──
        if (route === '/ping') {
          return json({ ok: true, version: '0.2.0', at: Date.now(), origin: originOf(ctx) })
        }

        // ── 令牌校验：其余路由一律要 ──
        //
        // 页面里注入的令牌会随页面一起存活；Host 重启后页面上的那份可能已经过时。
        // 这里回 409 并给出明确文案，让前端能提示"请刷新页面"，而不是含糊的 403。
        if (given !== token) {
          return json({
            ok: false,
            error: '插件已重载，令牌已更新，请刷新页面',
            reason: 'stale-token',
          }, 409)
        }

        // ── hls.js：自建路由，理由见文件头注释 ──
        if (route === '/asset/hls.min.js') {
          try {
            const bytes = await readFile(HLS_ASSET_PATH)
            const etag = '"' + createHash('sha1').update(bytes).digest('hex').slice(0, 12) + '"'
            if (request.headers.get('if-none-match') === etag) {
              return new Response(null, { status: 304, headers: { etag } })
            }
            return new Response(bytes, {
              headers: {
                'content-type': 'text/javascript; charset=utf-8',
                'cache-control': 'public, max-age=31536000, immutable',
                etag,
              },
            })
          } catch (e) {
            return json({ ok: false, error: 'hls.js 未随包提供：' + String((e && e.message) || e) }, 500)
          }
        }

        // ── 房间基础信息 ──
        if (route === '/room') {
          const roomId = (url.searchParams.get('roomId') || '').trim()
          if (badRoom(roomId)) return json({ ok: false, error: '房间号必须是数字' }, 400)
          try {
            const d = await fetchRoomInfo(roomId)
            return json({
              ok: true,
              room: {
                roomId: String(d.room_id),
                shortId: d.short_id,
                uid: d.uid,
                title: d.title,
                live: d.live_status === 1,
                online: d.online,
                cover: d.keyframe || d.user_cover || '',
                area: d.area_name,
              },
            })
          } catch (e) {
            return json({ ok: false, error: String((e && e.message) || e) }, 502)
          }
        }

        // ── 取流 ──
        if (route === '/play-url') {
          const roomId = (url.searchParams.get('roomId') || '').trim()
          if (badRoom(roomId)) return json({ ok: false, error: '房间号必须是数字' }, 400)
          const qn = Number(url.searchParams.get('qn') || 10000)
          const codec = Number(url.searchParams.get('codec') || 0)
          if (!Number.isFinite(qn) || qn <= 0) return json({ ok: false, error: 'qn 非法' }, 400)
          if (![0, 1, 2].includes(codec)) return json({ ok: false, error: 'codec 只能是 0/1/2' }, 400)

          let resolved
          try {
            resolved = await resolveStream(roomId, qn, codec)
          } catch (e) {
            return json({ ok: false, error: String((e && e.message) || e), notes: e.notes || [] }, 502)
          }

          const { stream, channel, notes } = resolved
          const wrap = (target) =>
            PREFIX + '/' + (stream.format === 'flv' ? 'media' : 'hls') +
            '?u=' + b64u(target) + '&t=' + encodeURIComponent(token) + '&c=' + channel

          return json({
            ok: true,
            stream: {
              // 播放器只认代理地址：请求头与 Range 都由 Host 负责
              url: stream.format === 'flv' ? wrap(stream.url) : wrap(stream.url),
              protocol: stream.protocol,
              format: stream.format,
              codec: stream.codec,
              // ★ 实际到手画质只认 current_qn；accept_qn 会谎报（实测请求 10000 被压到 250 仍列 10000）
              qn: stream.currentQn,
              qnLabel: QN_LABEL[stream.currentQn] || String(stream.currentQn),
              acceptQn: stream.acceptQn,
              acceptQnLabels: stream.acceptQn.map((v) => ({ qn: v, label: QN_LABEL[v] || String(v) })),
              videoCodecs: stream.videoCodecs,
              media: stream.media,
              channel,
              notes,
            },
          })
        }

        // ── HLS 清单代理（改写分片地址）──
        if (route === '/hls') {
          const channel = url.searchParams.get('c') === 'app' ? 'app' : 'web'
          const target = decodeTarget(url.searchParams.get('u'))
          if (target === null) return json({ ok: false, error: 'u 参数非法' }, 400)

          try {
            const upstream = await fetchUpstream(target, channel)
            if (!upstream.ok) {
              // 上游 4xx/5xx 大多是一段 HTML 错误页。原样透传会被当成清单，
              // 播放器只会说"清单解析失败"，看不出真实原因（通常是签名过期）。
              return json({
                ok: false,
                error: '上游清单返回 ' + upstream.status + '（多为签名过期，请重新取流）',
              }, 502)
            }
            const text = await upstream.text()
            const contentType = upstream.headers.get('content-type') || ''
            if (!text.startsWith('#EXTM3U')) {
              // 状态码 200 但内容不是清单 —— 也是异常，不能当清单喂给播放器
              return json({
                ok: false,
                error: '上游返回的不是 HLS 清单（content-type=' + contentType + '）',
              }, 502)
            }
            const body = rewriteManifest(text, upstream.url || target, (abs, kind) =>
              PREFIX + '/' + kind + '?u=' + b64u(abs) + '&t=' + encodeURIComponent(token) + '&c=' + channel)
            return new Response(body, {
              headers: {
                'content-type': 'application/vnd.apple.mpegurl',
                'cache-control': 'no-store',
                'access-control-allow-origin': '*',
              },
            })
          } catch (e) {
            return json({ ok: false, error: String((e && e.message) || e) }, 502)
          }
        }

        // ── 媒体分片代理（Range 直通）──
        if (route === '/media') {
          const channel = url.searchParams.get('c') === 'app' ? 'app' : 'web'
          const target = decodeTarget(url.searchParams.get('u'))
          if (target === null) return json({ ok: false, error: 'u 参数非法' }, 400)

          try {
            const upstream = await fetchUpstream(target, channel, request.headers.get('range') || undefined)
            const headers = { 'cache-control': 'no-store', 'access-control-allow-origin': '*' }
            for (const header of ['content-type', 'content-length', 'content-range', 'etag', 'last-modified']) {
              const value = upstream.headers.get(header)
              if (value !== null) headers[header] = value
            }
            // 客户端 Range 原样传上游，回透三段头；上游没报就补上，hls.js 依赖它
            if (!headers['accept-ranges']) headers['accept-ranges'] = 'bytes'
            return new Response(upstream.body, { status: upstream.status, headers })
          } catch (e) {
            return json({ ok: false, error: String((e && e.message) || e) }, 502)
          }
        }

        return json({ ok: false, error: 'unknown route: ' + route }, 404)
      },
    }),
  )
}

function decodeTarget(raw) {
  if (!raw) return null
  let target
  try {
    target = unb64u(raw)
    new URL(target)
  } catch {
    return null
  }
  return target
}

function originOf(ctx) {
  try {
    return ctx.webServer.getOrigin()
  } catch {
    return undefined
  }
}
