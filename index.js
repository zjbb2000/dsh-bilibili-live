/**
 * dsh-bili-live · Host half
 *
 * 设计修正（M0 实测）：
 *   installed bundle 的 client 半**没有** host.call / harness，
 *   但有完整浏览器能力（fetch / setTimeout 都可用）。
 *   因此 Client ↔ Host 走 HTTP：
 *     Host:  ctx.webServer.register({ kind:'prefix', path:'/bili-live-api', resource })
 *     Client: fetch('/bili-live-api/...')
 *
 * M0 只注册一个健康检查路由，用于验证通路。
 */

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export const name = 'dsh-bili-live'

/** webServer 提供 HTTP 路由能力。 */
export const inject = ['webServer']

const PREFIX = '/bili-live-api'

/** 统一 JSON 响应。 */
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

export function apply(ctx) {
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: PREFIX,
      resource: async (request) => {
        const url = new URL(request.url)
        const route = url.pathname.slice(PREFIX.length) || '/'

        // ── 健康检查 ──
        if (route === '/ping') {
          return json({ ok: true, version: '0.1.0', at: Date.now() })
        }

        // ── 房间基础信息 ──
        if (route === '/room') {
          const roomId = (url.searchParams.get('roomId') || '').trim()
          if (!/^\d+$/.test(roomId)) return json({ ok: false, error: '房间号必须是数字' }, 400)
          try {
            const res = await fetch(
              'https://api.live.bilibili.com/room/v1/Room/get_info?room_id=' + roomId,
              {
                headers: {
                  'User-Agent': BROWSER_UA,
                  Referer: 'https://live.bilibili.com/',
                },
              },
            )
            const body = await res.json()
            if (body.code !== 0) {
              return json({ ok: false, error: body.message || 'code=' + body.code })
            }
            const d = body.data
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

        return json({ ok: false, error: 'unknown route: ' + route }, 404)
      },
    }),
  )
}
