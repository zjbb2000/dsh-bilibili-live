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
import QRCode from 'qrcode'

import {
  QN_LABEL,
  fetchRoomInfo,
  fetchUpstream,
  resolveStream,
  rewriteManifest,
  fetchQrcode,
  pollQrcode,
  fetchLoginStatus,
  sendLiveDanmaku,
  hasLoginCookies,
  cookieHeader,
  liveStatusMode,
  fetchFollowings,
  fetchLiveStatuses,
  resolveReplay,
} from './bili.js'
import { DanmakuHub } from './danmaku.js'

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
   * 弹幕中枢：一个进程一个，把每个房间的上游连接收敛成一条，
   * 再按前端订阅者广播。插件卸载时 `dispose()` 会断开所有上游连接 ——
   * 弹幕是永不结束的连接，卸载后还挂着就是资源泄漏。
   */
  const hub = new DanmakuHub({
    WebSocketImpl: globalThis.WebSocket,
    warn: (msg) => console.warn('[dsh-bili-live] ' + msg),
  })
  ctx.effect(() => () => hub.dispose())

  // ── M3：B 站登录凭据（只进 ctx.credentials，绝不进 config / localStorage）──
  //
  // credentialKey 格式是 `<scope>/<id>`，两段都必须是小写连字符标识符。
  // scope 用插件名去掉前缀（bili-live），id 用 session。
  const CRED_KEY = 'bili-live/session'

  /** 凭据服务是可选依赖：取不到时登录功能禁用，但取流/弹幕等 M1/M2 功能不受影响。 */
  function credentials() {
    const c = ctx.get('credentials')
    return c && typeof c.readRecord === 'function' ? c : null
  }

  /** 读回 B 站凭据；任何异常都当成"未登录"，不让存储层故障拖垮面板。 */
  async function readBiliCred() {
    const c = credentials()
    if (!c) return null
    try {
      const rec = await c.readRecord(CRED_KEY)
      if (!rec || rec.kind !== 'grant' || !rec.payload) return null
      return {
        SESSDATA: String(rec.payload.SESSDATA || ''),
        bili_jct: String(rec.payload.bili_jct || ''),
        DedeUserID: String(rec.payload.DedeUserID || ''),
        buvid3: String(rec.payload.buvid3 || ''),
        buvid4: String(rec.payload.buvid4 || ''),
      }
    } catch (e) {
      console.warn('[dsh-bili-live] 读凭据失败（当作未登录）：' + (e && e.message))
      return null
    }
  }

  /** 写凭据。buvid 不是凭据但一起存，避免每次重启都重新取（方案 M3 第 4 条）。 */
  async function writeBiliCred(cookies) {
    const c = credentials()
    if (!c) throw new Error('当前环境没有凭据服务，无法保存登录状态')
    const payload = {
      SESSDATA: String(cookies.SESSDATA || ''),
      bili_jct: String(cookies.bili_jct || ''),
      DedeUserID: String(cookies.DedeUserID || ''),
      buvid3: String(cookies.buvid3 || ''),
      buvid4: String(cookies.buvid4 || ''),
      savedAt: Date.now(),
    }
    await c.modifyRecord(CRED_KEY, async () => ({ kind: 'grant', payload }))
    return payload
  }

  /** 退出登录：删掉凭据记录。 */
  async function clearBiliCred() {
    const c = credentials()
    if (!c) return
    await c.deleteRecord(CRED_KEY)
  }

  /**
   * 把当前登录身份同步给弹幕中枢（M3）。
   *
   * 弹幕 token 与 uid 在握手时绑定：换身份后必须重连，
   * 否则弹幕里一直是旧身份（未登录时昵称全是 `*`，登录后会看到真实昵称）。
   * 失败不致命 —— 弹幕下一轮重连也会重新读 hub 上的身份。
   */
  async function syncHubIdentity() {
    const cred = await readBiliCred()
    if (!cred || !hasLoginCookies(cred)) {
      hub.setIdentity(null, 0)
      return
    }
    let uid = 0
    try {
      const status = await fetchLoginStatus(cookieHeader(cred))
      uid = status.isLogin ? Number(status.mid) || 0 : 0
    } catch { /* 拿不到 uid 就当匿名，不影响弹幕接收 */ }
    hub.setIdentity(cred, uid)
  }

  // 插件启动时同步一次（重启后从 credentials 恢复登录态）
  void syncHubIdentity()

  // ── M5：进程内缓存（关注列表 TTL 10min、状态 TTL 60s，force 跳过）──
  const M5_CACHE = {
    following: { at: 0, value: null },
    statuses: Object.create(null),
  }
  const FOLLOWING_TTL = 10 * 60 * 1000
  const STATUS_TTL = 60 * 1000
  function cacheFresh(entry, ttl) {
    return entry.value !== null && Date.now() - entry.at < ttl
  }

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
          return json({ ok: true, version: '0.5.4', at: Date.now(), origin: originOf(ctx) })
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

        // ── M5：关注列表 ──
        // 未登录 B 站账号（ctx.credentials 里没 SESSDATA）时不调 B 站，明确返回 reason。
        if (route === '/following') {
          const cred = await readBiliCred()
          if (!cred || !hasLoginCookies(cred)) {
            return json({ ok: false, reason: 'unauthenticated-bili', entries: [] })
          }
          const force = url.searchParams.get('force') === '1'
          if (!force && cacheFresh(M5_CACHE.following, FOLLOWING_TTL)) {
            return json({ ok: true, ...M5_CACHE.following.value, cached: true })
          }
          try {
            const result = await fetchFollowings(cred.DedeUserID, cookieHeader(cred), {
              pageSize: 50, maxPages: 10,
            })
            const value = {
              entries: result.entries,
              total: result.total,
              truncated: result.truncated,
              at: Date.now(),
            }
            M5_CACHE.following = { at: value.at, value }
            return json({ ok: true, ...value })
          } catch (e) {
            const status = e.reason === 'unauthenticated-bili' ? 401 : 502
            return json({ ok: false, reason: e.reason || 'error', error: String((e && e.message) || e) },
              status)
          }
        }

        // ── M5：批量开播状态（免 B 站 Cookie；force=1 跳过 60s 缓存）──
        if (route === '/following/status') {
          const cred = await readBiliCred()
          const biliLoggedIn = Boolean(cred && hasLoginCookies(cred))
          // 未登录 B 站账号时不调 B 站 —— 不能让一个只有 DSH 会话的人
          // 用 ?mid= 把本插件当成任意 mid 的状态查询代理。
          if (!biliLoggedIn) {
            return json({ ok: false, reason: 'unauthenticated-bili', statuses: {} })
          }
          const mids = url.searchParams.getAll('mid')
          let list = mids
          if (list.length === 0) {
            if (!cacheFresh(M5_CACHE.following, FOLLOWING_TTL)) {
              try {
                const result = await fetchFollowings(cred.DedeUserID, cookieHeader(cred), {
                  pageSize: 50, maxPages: 10,
                })
                const at = Date.now()
                M5_CACHE.following = {
                  at, value: { entries: result.entries, total: result.total, truncated: result.truncated, at },
                }
              } catch { /* 拉不到关注就用旧缓存 */ }
            }
            list = (M5_CACHE.following.value && M5_CACHE.following.value.entries || []).map((e) => e.mid)
          }
          if (list.length === 0) {
            // 已登录但一个关注都没有：不是鉴权问题，给一个空结果即可
            return json({ ok: true, statuses: {}, at: Date.now(), empty: true })
          }
          // 缓存按 mid 集合签名隔离：不同人/不同关注集不能共用同一份 statuses。
          const key = list.slice().sort().join(',')
          const force = url.searchParams.get('force') === '1'
          const cached = M5_CACHE.statuses[key]
          if (!force && cached && cacheFresh(cached, STATUS_TTL)) {
            return json({ ok: true, statuses: cached.value, at: cached.at, cached: true })
          }
          try {
            // 按 100 个 mid 分批（bili.js chunkMids 内部去重、分批）
            const statuses = await fetchLiveStatuses(list)
            const at = Date.now()
            M5_CACHE.statuses = { [key]: { at, value: statuses } }
            return json({ ok: true, statuses, at })
          } catch (e) {
            return json({ ok: false, reason: 'error', error: String((e && e.message) || e) }, 502)
          }
        }

        // ── M5：点播回放（live_status=0/2 的兜底；实测见 plan §6.5「实测结论」）──
        if (route === '/replay') {
          const roomId = (url.searchParams.get('roomId') || '').trim()
          if (badRoom(roomId)) return json({ ok: false, error: '房间号必须是数字' }, 400)
          const cred = await readBiliCred()
          if (!cred || !hasLoginCookies(cred)) {
            return json({ ok: false, reason: 'unauthenticated-bili' })
          }
          try {
            const room = await fetchRoomInfo(roomId)
            const replay = await resolveReplay(room.uid, cookieHeader(cred))
            return json({
              ok: true,
              mode: 'replay',
              bvid: replay.bvid,
              cid: replay.cid,
              title: replay.title,
              archiveKind: replay.archiveKind,
              stream: {
                url: PREFIX + '/media?u=' + b64u(replay.url) + '&c=web',
                format: 'mp4',
                size: replay.size,
              },
            })
          } catch (e) {
            const reason = e.reason || 'error'
            return json({ ok: false, reason, error: String((e && e.message) || e) },
              reason === 'unauthenticated-bili' ? 401 : 502)
          }
        }

        // ── M3：扫码登录 ──
        // 所有 auth 路由都经过上面的会话鉴权；B 站凭据只进 ctx.credentials。
        if (route === '/auth/qrcode') {
          try {
            const { url, qrcodeKey } = await fetchQrcode()
            // 二维码内容用成熟的 qrcode 库生成（Host 半），前端只需 <img src>。
            // 不引前端库，也不让浏览器直连 B 站（无 CORS）。
            const png = await QRCode.toDataURL(url, {
              errorCorrectionLevel: 'M', margin: 1, width: 220,
            })
            return json({ ok: true, qrcodeKey, png })
          } catch (e) {
            return json({ ok: false, error: String((e && e.message) || e) }, 502)
          }
        }

        if (route === '/auth/poll') {
          const key = (url.searchParams.get('key') || '').trim()
          if (!key) return json({ ok: false, error: '缺少 qrcode_key' }, 400)
          try {
            const result = await pollQrcode(key)
            if (result.status === 'success') {
              const missing = ['SESSDATA', 'bili_jct', 'DedeUserID']
                .filter((name) => !result.cookies[name])
              if (missing.length > 0) {
                // 登录成功但没拿到完整 cookie：不写半套凭据（发弹幕会 -101）
                return json({
                  ok: false,
                  status: 'error',
                  error: '登录成功但缺少 cookie：' + missing.join(', ') + '，请重试',
                }, 502)
              }
              // 带上已有的 buvid（如果有），避免登录后 buvid 变化导致风控
              const existing = (await readBiliCred()) || {}
              const saved = await writeBiliCred({
                ...result.cookies,
                buvid3: existing.buvid3 || result.cookies.buvid3 || '',
                buvid4: existing.buvid4 || result.cookies.buvid4 || '',
              })
              const status = await fetchLoginStatus(cookieHeader(saved))
              await syncHubIdentity()
              return json({
                ok: true, status: 'success',
                isLogin: status.isLogin,
                uname: status.uname,
                mid: status.mid,
              })
            }
            return json({ ok: true, status: result.status, rawCode: result.rawCode })
          } catch (e) {
            return json({ ok: false, error: String((e && e.message) || e) }, 502)
          }
        }

        if (route === '/auth/status') {
          try {
            const cred = await readBiliCred()
            if (!cred || !hasLoginCookies(cred)) {
              return json({ ok: true, isLogin: false, uname: '', mid: '' })
            }
            const status = await fetchLoginStatus(cookieHeader(cred))
            // 重启后 hub 是空的，前端第一次查状态时补一次同步；
            // 只在身份不一致时做，避免每次 status 都把弹幕重连一遍。
            const syncedMid = String(hub.uid || '')
            if (status.isLogin && status.mid && syncedMid !== String(status.mid)) {
              await syncHubIdentity()
            }
            return json({
              ok: true,
              isLogin: status.isLogin,
              uname: status.uname,
              mid: status.mid,
              needCaptcha: status.needCaptcha,
            })
          } catch (e) {
            return json({ ok: true, isLogin: false, error: String((e && e.message) || e) })
          }
        }

        if (route === '/auth/logout') {
          try {
            await clearBiliCred()
            await syncHubIdentity()
            return json({ ok: true, isLogin: false })
          } catch (e) {
            return json({ ok: false, error: String((e && e.message) || e) }, 502)
          }
        }

        // ── M3：发弹幕 ──
        // 用 GET + query：宿主 webServer 的 resource 路由只接受 GET/HEAD，
        // POST 会在到达 handler 前被拒为 405（已实测，见 dsh-host-webserver/src/index.ts:501）。
        if (route === '/danmaku/send') {
          const roomId = (url.searchParams.get('roomId') || '').trim()
          if (badRoom(roomId)) return json({ ok: false, error: '房间号必须是数字' }, 400)
          const msg = String(url.searchParams.get('msg') || '').slice(0, 100)
          const cred = await readBiliCred()
          try {
            const result = await sendLiveDanmaku(roomId, msg, cred)
            return json(result, result.ok ? 200 : 400)
          } catch (e) {
            return json({ ok: false, error: String((e && e.message) || e) }, 502)
          }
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
            // M3：登录态下带 B 站 cookie，才有机会拿到 current_qn=10000 原画
            const cred = await readBiliCred()
            // M5：live_status=0/2 实测没有 playurl（见 plan §6.5「实测结论」），
            // 直接返回 offline 让客户端走 /replay 点播分支，不再假装取流失败。
            const room = await fetchRoomInfo(roomId)
            const live_status = Number(room.live_status) || 0
            if (live_status !== 1) {
              return json({
                ok: false,
                reason: 'offline',
                mode: liveStatusMode(live_status),
                live_status,
                room: {
                  roomId: String(room.room_id),
                  uid: room.uid,
                  title: room.title,
                  live: false,
                },
              })
            }
            resolved = await resolveStream(roomId, qn, codec, cred)
          } catch (e) {
            return json({ ok: false, error: String((e && e.message) || e), notes: e.notes || [] }, 502)
          }

          const { stream, channel, notes } = resolved
          const wrap = (target) =>
            PREFIX + '/' + (stream.format === 'flv' ? 'media' : 'hls') +
            '?u=' + b64u(target) + '&c=' + channel

          return json({
            ok: true,
            mode: 'live',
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

        // ── 弹幕：SSE 推送 ──
        //
        // 为什么是 SSE 而不是方案 §3.1 原写的自建 WebSocket：
        //   1. `webServer.register` 返回的 Response 本来就被逐块写出（flushHeaders +
        //      getReader 循环），流式是宿主原生能力，不需要自己写握手和帧解析；
        //   2. 自建 WS 服务端要么手写 RFC6455（几百行易错代码），要么依赖 `ws` 包，
        //      而插件包无法可靠解析到 app.asar 里那一份；
        //   3. 最关键的：SSE 与普通路由**共用同一套鉴权**（上面那段 requestRejection），
        //      不必为 upgrade 请求单独再造一套 —— §1.11 的三次错误全出在"自己造"。
        // 上游那一段仍然是真 WebSocket（B 站要求），Node 24 / Electron 44 自带。
        if (route === '/danmaku') {
          const roomId = (url.searchParams.get('roomId') || '').trim()
          if (badRoom(roomId)) return json({ ok: false, error: '房间号必须是数字' }, 400)
          return streamDanmaku(hub, roomId, request)
        }

        // ── 弹幕连接诊断（不给弹幕内容，只给状态，便于排查）──
        if (route === '/danmaku/status') {
          return json({ ok: true, channels: hub.stats() })
        }

        return json({ ok: false, error: 'unknown route: ' + route }, 404)
      },
    }),
  )
}

/**
 * 把弹幕中枢的事件流包装成 `text/event-stream`。
 *
 * 三条容易漏的细节：
 *   1. **必须立刻发一次注释行**。浏览器要等到第一个字节才认为连接建立，
 *      而某房间可能十几秒都没人说话 —— 不发的话 `EventSource.onopen` 迟迟不触发，
 *      界面会一直显示"连接中"。
 *   2. **客户端断开时必须退订**。`request.signal` 在连接关闭时 abort，
 *      不退订的话，用户关掉面板后上游连接还在跑。
 *   3. 出错时发 `event: error` 而不是把流切断 —— 让前端能显示原因并自行决定重连。
 */
function streamDanmaku(hub, roomId, request) {
  const encoder = new TextEncoder()
  let subscription = null
  let heartbeat = null

  const stream = new ReadableStream({
    start(controller) {
      let closed = false
      const write = (chunk) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(chunk))
        } catch {
          // 连接已断，交给 cancel() 收尾
          closed = true
        }
      }
      const send = (event, data) => {
        write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')
      }

      // ★ 先把头刷出去，EventSource 才会立刻进入 open 状态
      write(': connected\n\n')

      subscription = hub.subscribe(roomId, send)

      // SSE 注释心跳：防止中间的代理/浏览器把长时间静默的连接掐掉
      heartbeat = setInterval(() => write(': ping\n\n'), 20000)
      if (typeof heartbeat.unref === 'function') heartbeat.unref()

      const cleanup = () => {
        if (closed) return
        closed = true
        if (heartbeat) { clearInterval(heartbeat); heartbeat = null }
        if (subscription) { subscription.close(); subscription = null }
        try { controller.close() } catch { /* 已经关了 */ }
      }

      request.signal.addEventListener('abort', cleanup, { once: true })
      this._cleanup = cleanup
    },
    cancel() {
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null }
      if (subscription) { subscription.close(); subscription = null }
    },
  })

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      // nginx 之类的反向代理会缓冲 SSE，关掉它
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    },
  })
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
