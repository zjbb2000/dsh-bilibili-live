/**
 * dsh-bili-live · Host half
 *
 * M0: 仅验证插件装载与 host.call 通路，不含业务逻辑。
 */

/** B站请求所需的浏览器抬头（避免 -352 风控）。 */
const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export const name = 'dsh-bili-live'

export function apply(ctx) {
  // ── host.call 处理器：健康检查 ──
  ctx.effect(() => ctx.harness.handle('ping', async () => ({
    ok: true,
    version: '0.1.0',
    at: Date.now(),
  })))

  // ── 取房间基础信息（M1 的最小前置）──
  ctx.effect(() => ctx.harness.handle('room.info', async (args) => {
    const roomId = String(args?.roomId ?? '').trim()
    if (!/^\d+$/.test(roomId)) return { ok: false, error: '房间号必须是数字' }

    try {
      const url = 'https://api.live.bilibili.com/room/v1/Room/get_info?room_id=' + roomId
      const res = await fetch(url, {
        headers: {
          'User-Agent': BROWSER_UA,
          Referer: 'https://live.bilibili.com/',
        },
      })
      const json = await res.json()
      if (json.code !== 0) return { ok: false, error: json.message || 'code=' + json.code }
      const d = json.data
      return {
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
      }
    } catch (e) {
      return { ok: false, error: String(e?.message || e) }
    }
  }))
}
