/**
 * 临时探针：M5 开工前实测（不下断言，只看真实返回）。
 *   node dev/probe-m5.mjs
 */
import { fetchWbiKeys, mixinKey, signWbi, fetchRoomInfo, BROWSER_UA } from '../bili.js'

const j = async (url, opts = {}) => {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, Referer: 'https://live.bilibili.com/', ...(opts.headers || {}) },
      signal: AbortSignal.timeout(15000),
    })
    const t = await res.text()
    let body
    try { body = JSON.parse(t) } catch { body = t.slice(0, 300) }
    console.log('\n>>>', url.slice(0, 200))
    console.log('status', res.status, JSON.stringify(body).slice(0, 2000))
    return body
  } catch (e) {
    console.log('\n>>>', url.slice(0, 200), 'ERROR', e.message)
    return null
  }
}

// A. room_init 与 app-room 对轮播房间的返回
await j('https://api.live.bilibili.com/room/v1/Room/room_init?id=5440')
await j('https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?appkey=iVGUTjsxvpLeuDCf&build=6250300&platform=android&mobi_app=android&device=android&device_name=MuMu&codec=0&protocol=0,1&format=0,2&qn=250&room_id=5440')

// B. 下播房间 mid=2 的回放线索：space arc search（带 WBI），失败就换第三方聚合接口
const keys = await fetchWbiKeys('')
console.log('wbi keys', keys)
const mix = mixinKey(keys.imgKey, keys.subKey)
const signed = signWbi({ mid: '2', ps: '10', pn: '1', order: 'pubdate', platform: 'web', web_location: '1550101' }, mix)
await j('https://api.bilibili.com/x/space/wbi/arc/search?' + signed.query + '&w_rid=' + signed.w_rid)
await j('https://api.live.bilibili.com/xlive/web-room/v1/index/getRoomBaseInfo?req_biz=web_room_componet&room_ids=1024')

// C. 公开视频 playurl：fnval=0 给 durl 吗（用一个已知的合法 BV）
await j('https://api.bilibili.com/x/web-interface/view?bvid=BV1xx411c7mD')
await j('https://api.bilibili.com/x/player/playurl?bvid=BV1xx411c7mD&cid=0&qn=64&fnval=0&fnver=0&fourk=0')

// D. 直播回放列表：自己 14 天的接口在无 cookie 下返回什么
await j('https://api.live.bilibili.com/xlive/app-blink/v1/anchorVideo/AnchorGetReplayList?page=1&page_size=2')
await j('https://api.live.bilibili.com/xlive/web-room/v1/videoService/GetOtherSliceList?live_uid=2&time_range=1&page=1&page_size=2')
