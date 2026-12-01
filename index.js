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

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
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
 * `webServer` 提供 HTTP 路由，`connection` 提供**鉴权**。
 *
 * 鉴权不再自己造令牌，而是直接用 DSH 自己的会话凭据 ——
 * `ctx.connection.requestRejection(request)` 会施加与 `/api` 完全相同的
 * Host/Origin 围栏 + 签名 cookie 校验（`BrowserAuth.isAuthenticated`：
 * HMAC-SHA256 签名、绑定 authority、有有效期、签名密钥持久化在 credentials 里）。
 *
 * 为什么不再自造令牌（两轮踩坑的结论）：
 *   1. 每进程随机生成 → 每次插件重载就让所有已打开页面失效；
 *   2. 落盘持久化 → 又引入了"注入到底有没有到达页面"这个额外的失败点，
 *      排查成本远高于它带来的那点隔离收益。
 * DSH 已经付过这份成本，直接复用。
 */
export const inject = ['webServer', 'connection']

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
   * 令牌：**不再自己生成**。
   *
   * 改成直接用 DSH 的会话凭据后，这里只剩一个给前端看的版本标记 ——
   * 前端不需要任何密钥就能调 API（浏览器会自动带上 `dsh-auth-*` cookie）。
   */
  ctx.effect(() => ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: '__DSH_BILI_LIVE__', value: { prefix: PREFIX } })
  }))

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: PREFIX,
      resource: async (request) => {
        const url = new URL(request.url)
        const route = url.pathname.slice(PREFIX.length) || '/'

        // ── 健康检查：不鉴权，便于排查（不返回任何凭据或流地址）──
        if (route === '/ping') {
          return json({ ok: true, version: '0.2.0', at: Date.now(), origin: originOf(ctx) })
        }

        /**
         * ── 鉴权：复用 DSH 的浏览器会话凭据 ──
         *
         * `requestRejection` 施加的正是 `/api` 那一套：
         * Host/Origin 围栏（防 DNS rebinding）+ `dsh-auth-*` 签名 cookie
         * （HMAC-SHA256、绑定 authority、带有效期）。
         *
         * 关键性质：**cookie 不会因为插件重载而失效**，
         * 因为签名密钥持久化在 credentials 里，不是进程内随机值。
         * 这正是之前那两轮 bug 的根源。
         *
         * 必须用 `ctx.get('connection')` 取：这是可选依赖，缺失时降级为"拒绝"，
         * 绝不能因为取不到鉴权服务就变成开放代理。
         */
        const rejection = rejectUnauthenticated(ctx, request)
        if (rejection !== undefined) {
          return json({
            ok: false,
            error: '需要先通过 DSH 的页面登录，请从 DSH 主窗口打开本页面',
            reason: 'unauthenticated',
          }, rejection)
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
            '?u=' + b64u(target) + '&c=' + channel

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
              PREFIX + '/' + kind + '?u=' + b64u(abs) + '&c=' + channel)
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

/**
 * 用 DSH 自己的会话凭据鉴权一个 Web 路由。
 *
 * @returns 401/403 表示应当拒绝；undefined 表示可以放行。
 *
 * 取不到 `connection` 时**一律拒绝**（返回 401）：
 * 宁可功能不可用，也不能让 `/bili-live-api` 变成一个
 * 任何本机进程都能用的、带 B 站请求能力的开放代理。
 */
function rejectUnauthenticated(ctx, request) {
  const connection = ctx.get('connection')
  if (!connection || typeof connection.requestRejection !== 'function') return 401
  try {
    // 传入被剥离的 headers：resource 拿到的是 Fetch Request，headers 是 Headers 实例，
    // requestRejection 两种形态都接受。
    return connection.requestRejection({ headers: request.headers })
  } catch (e) {
    console.warn('[dsh-bili-live] 鉴权检查抛错，按拒绝处理：' + (e && e.message))
    return 401
  }
}
