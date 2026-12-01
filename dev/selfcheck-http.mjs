/**
 * 自检：Host 半的 HTTP 路由（用假的 ctx 驱动真实的 apply()，不碰运行中的 GUI）
 *
 *   node dev/selfcheck-http.mjs
 *
 * 覆盖：令牌校验、/room、/play-url、/hls 清单重写、/media Range 代理、白名单拒斥、hls.js 投放。
 */

import { apply } from '../index.js'

let failed = 0
function check(name, condition, detail) {
  if (condition) {
    console.log('  ✓ ' + name)
    return
  }
  failed += 1
  console.log('  ✗ ' + name + (detail === undefined ? '' : ' → ' + detail))
}

// ── 假 ctx：只实现本插件用到的 effect / on / webServer.register ──
let resource
let injectListener
const disposers = []
const ctx = {
  effect(factory) {
    const dispose = factory()
    if (typeof dispose === 'function') disposers.push(dispose)
    return dispose
  },
  on(event, listener) {
    if (event === 'webserver/index-inject') injectListener = listener
    return () => {}
  },
  webServer: {
    register(route) {
      resource = route.resource
      return () => { resource = undefined }
    },
    getOrigin: () => 'http://127.0.0.1:65020',
  },
}

await apply(ctx)
check('apply 注册了 prefix 路由', typeof resource === 'function')

const table = []
injectListener(table)
const injected = table.find((row) => row.kind === 'global' && row.name === '__DSH_BILI_LIVE__')
check('index injection 下发令牌', Boolean(injected && injected.value.token))
const token = injected.value.token
const origin = 'http://127.0.0.1:65020'

const call = (path, headers) =>
  resource(new Request(origin + path, { headers: headers || {} }))

const callJson = async (path, headers) => {
  const res = await call(path, headers)
  return { status: res.status, body: await res.json() }
}

const t = (path) => path + (path.includes('?') ? '&' : '?') + 't=' + token

console.log('令牌与基础路由')
{
  const ping = await callJson('/bili-live-api/ping')
  check('/ping 免令牌', ping.status === 200 && ping.body.ok === true, JSON.stringify(ping.body))
  const denied = await callJson('/bili-live-api/room?roomId=6')
  // 409 + reason=stale-token：前端据此区分"没带令牌"和"令牌过期了，请刷新页面"
  check('无令牌/旧令牌 → 409', denied.status === 409, String(denied.status))
  check('409 带 stale-token 标记', denied.body && denied.body.reason === 'stale-token', JSON.stringify(denied.body))
  const headerToken = await callJson('/bili-live-api/room?roomId=6', { 'x-bili-live-token': token })
  check('令牌也可走请求头', headerToken.status === 200, String(headerToken.status))
  const badRoom = await callJson(t('/bili-live-api/room?roomId=abc'))
  check('非数字房间号 400', badRoom.status === 400, String(badRoom.status))
  const unknown = await callJson(t('/bili-live-api/nope'))
  check('未知路由 404', unknown.status === 404, String(unknown.status))
}

console.log('hls.js 投放')
{
  const res = await call(t('/bili-live-api/asset/hls.min.js'))
  const text = await res.text()
  check('返回 200', res.status === 200, String(res.status))
  check('content-type 是 javascript', (res.headers.get('content-type') || '').includes('javascript'))
  check('内容是 hls.js', text.includes('Hls') && text.length > 100000, String(text.length))
}

console.log('取流')
let playUrl = null
{
  const { status, body } = await callJson(t('/bili-live-api/play-url?roomId=6&qn=10000&codec=0'))
  check('/play-url 返回 200', status === 200, JSON.stringify(body).slice(0, 200))
  check('拿到代理地址', Boolean(body.ok && body.stream && body.stream.url.startsWith('/bili-live-api/hls?u=')))
  check('回报实际 qn', Boolean(body.stream) && typeof body.stream.qn === 'number' && body.stream.qn > 0)
  check('封装是 HLS', Boolean(body.stream) && ['fmp4', 'ts'].includes(body.stream.format))
  check('画质标签存在', Boolean(body.stream && body.stream.qnLabel))
  playUrl = body.stream && body.stream.url

  const badQn = await callJson(t('/bili-live-api/play-url?roomId=6&qn=0'))
  check('qn=0 被拒 400', badQn.status === 400, String(badQn.status))
  const badCodec = await callJson(t('/bili-live-api/play-url?roomId=6&codec=9'))
  check('codec=9 被拒 400', badCodec.status === 400, String(badCodec.status))
}

console.log('清单代理')
let firstSegment = null
{
  const res = await call(playUrl)
  const text = await res.text()
  check('清单 200', res.status === 200, String(res.status))
  check('是 m3u8', text.startsWith('#EXTM3U'))

  // ★ 实测约 30% 的取流会返回主清单（master playlist），
  //   此时清单里是 #EXT-X-STREAM-INF + 子清单地址，没有媒体分片。
  //   这不是失败，是正确的中间层 —— 必须继续跟一层。
  let mediaText = text
  let mediaUrl = playUrl
  if (text.includes('#EXT-X-STREAM-INF')) {
    const variantLine = text.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'))
    check('主清单的子清单已改写为代理', Boolean(variantLine) && variantLine.startsWith('/bili-live-api/hls?u='), variantLine)
    mediaUrl = variantLine
    const vres = await call(mediaUrl)
    mediaText = await vres.text()
    check('子清单 200', vres.status === 200, String(vres.status))
  }

  check('分片已改写为代理地址', mediaText.includes('/bili-live-api/media?u='))
  check('包含 EXT-X-MAP 改写', mediaText.includes('URI="/bili-live-api/media?u='))
  firstSegment = mediaText.split('\n').find((line) => line.startsWith('/bili-live-api/media?u='))
}

console.log('Range 媒体代理')
if (firstSegment) {
  const ranged = await call(firstSegment, { range: 'bytes=0-2047' })
  check('分片 206', ranged.status === 206, String(ranged.status))
  check('回透 Content-Range', Boolean(ranged.headers.get('content-range')))
  check('Content-Length = 2048', ranged.headers.get('content-length') === '2048', ranged.headers.get('content-length'))
  check('CORS 放开', ranged.headers.get('access-control-allow-origin') === '*')
  const body = await ranged.arrayBuffer()
  check('实际字节数 2048', body.byteLength === 2048, String(body.byteLength))

  const whole = await call(firstSegment)
  check('无 Range 也 200', whole.status === 200, String(whole.status))
  await whole.arrayBuffer()
}

console.log('令牌跨重启稳定（修复：重装插件后页面里的令牌必须还有效）')
{
  // 同一 DSH_HOME 下重新 apply 一次，模拟 Host 重启
  let resource2
  let inject2
  const ctx2 = {
    effect(factory) { return factory() },
    on(event, listener) { if (event === 'webserver/index-inject') inject2 = listener; return () => {} },
    webServer: { register(route) { resource2 = route.resource; return () => {} }, getOrigin: () => 'http://127.0.0.1:65020' },
  }
  await apply(ctx2)
  const table2 = []
  inject2(table2)
  const token2 = table2.find((row) => row.kind === 'global' && row.name === '__DSH_BILI_LIVE__').value.token
  check('重启后令牌不变', token2 === token, token2.slice(0, 8) + ' vs ' + token.slice(0, 8))
  // 用"旧"令牌仍然能访问，这才是用户真正需要的行为
  const res = await resource2(new Request(origin + '/bili-live-api/room?roomId=6&t=' + token))
  check('旧令牌在重启后仍然有效', res.status === 200, String(res.status))
  await res.json()
}

console.log('SSRF 白名单')
{
  const evil = Buffer.from('https://evil.example.com/x').toString('base64url')
  const res = await call(t('/bili-live-api/media?u=' + evil))
  check('外部域被拒', res.status === 502, String(res.status))
  const body = await res.json()
  check('错误说明含白名单', String(body.error).includes('白名单'), body.error)
  const garbage = await call(t('/bili-live-api/media?u=%%%'))
  check('非法 u 被拒 400', garbage.status === 400, String(garbage.status))
}

for (const dispose of disposers) {
  try { dispose() } catch { /* 忽略清理异常 */ }
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
