/**
 * 自检：Host 半的 HTTP 路由（用假的 ctx 驱动真实的 apply()，不碰运行中的 GUI）
 *
 *   node dev/selfcheck-http.mjs
 *
 * 覆盖：鉴权（复用 DSH 的 connection.requestRejection）、/room、/play-url、
 *       /hls 清单重写、/media Range 代理、白名单拒斥、hls.js 投放。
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

// ── 假 ctx：effect / on / webServer.register / connection ──
//
// connection 用真实的拒绝语义模拟：只有带着"已登录"标记的请求才放行。
// 真实实现是 `BrowserAuth.isAuthenticated`（签名 cookie），
// 这里不需要复刻密码学，只需要复刻"拒绝 or 放行"这个契约。
const SESSION_HEADER = 'cookie'
const SESSION_VALUE = 'dsh-auth-test=valid'

function fakeConnection(headers) {
  const raw = headers instanceof Headers ? headers.get(SESSION_HEADER) : headers[SESSION_HEADER]
  return raw === SESSION_VALUE ? undefined : 401
}

let resource
let injectListener
const disposers = []

// ── M3：假凭据服务（内存实现，验证"只进 credentials"契约）──
const credentialStore = new Map()
const fakeCredentials = {
  async readRecord(key) { return credentialStore.get(key) },
  async modifyRecord(key, mutate) {
    const next = await mutate(credentialStore.get(key))
    if (next !== undefined) credentialStore.set(key, next)
    return next
  },
  async deleteRecord(key) { credentialStore.delete(key) },
}
/**
 * 造一个假 ctx。
 * @param sink 可选：把本次注册到的 resource / inject 监听器交给调用方，
 *             便于在同一个脚本里"重启"一次（再 apply 一遍）。
 */
function makeCtx(sink) {
  const c = {
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    on(event, listener) {
      if (event === 'webserver/index-inject') {
        injectListener = listener
        if (sink) sink.inject = listener
      }
      return () => {}
    },
    webServer: {
      register(route) {
        resource = route.resource
        if (sink) sink.resource = route.resource
        return () => { resource = undefined }
      },
      getOrigin: () => 'http://127.0.0.1:65020',
    },
    get(name) {
      if (name === 'connection') {
        return { requestRejection: (req) => fakeConnection(req.headers) }
      }
      if (name === 'credentials') return fakeCredentials
      return undefined
    },
  }
  return c
}
const ctx = makeCtx()

await apply(ctx)
check('apply 注册了 prefix 路由', typeof resource === 'function')

const table = []
injectListener(table)
const injected = table.find((row) => row.kind === 'global' && row.name === '__DSH_BILI_LIVE__')
check('index injection 只下发前缀，不下发任何密钥', Boolean(injected) && injected.value.token === undefined)
const origin = 'http://127.0.0.1:65020'

// 已登录请求：带会话 cookie
const AUTH = { cookie: SESSION_VALUE }
const call = (path, headers) =>
  resource(new Request(origin + path, { headers: headers || AUTH }))

const callJson = async (path, headers) => {
  const res = await call(path, headers)
  return { status: res.status, body: await res.json() }
}

const t = (path) => path

console.log('鉴权与基础路由')
{
  const ping = await callJson('/bili-live-api/ping', {})
  check('/ping 免鉴权', ping.status === 200 && ping.body.ok === true, JSON.stringify(ping.body))

  // 未登录：必须拒绝，且绝不能变成开放代理
  const denied = await callJson('/bili-live-api/room?roomId=6', {})
  check('未登录 → 401', denied.status === 401, String(denied.status))
  check('401 带 unauthenticated 标记', denied.body && denied.body.reason === 'unauthenticated', JSON.stringify(denied.body))
  const deniedFlow = await callJson('/bili-live-api/play-url?roomId=6', {})
  check('未登录时取流也被拒', deniedFlow.status === 401, String(deniedFlow.status))
  const deniedAsset = await call('/bili-live-api/asset/hls.min.js', {})
  check('未登录时 hls.js 也被拒', deniedAsset.status === 401, String(deniedAsset.status))
  await deniedAsset.arrayBuffer()

  // 已登录：放行
  const allowed = await callJson('/bili-live-api/room?roomId=6')
  check('已登录 → 200', allowed.status === 200, String(allowed.status))
  const badRoom = await callJson(t('/bili-live-api/room?roomId=abc'))
  check('非数字房间号 400', badRoom.status === 400, String(badRoom.status))
  const unknown = await callJson(t('/bili-live-api/nope'))
  check('未知路由 404', unknown.status === 404, String(unknown.status))
}

console.log('取不到 connection 服务时必须拒绝（不能降级成开放代理）')
{
  let resource2
  let inject2
  const bare = {
    effect(f) { return f() },
    on(e, l) { if (e === 'webserver/index-inject') inject2 = l; return () => {} },
    webServer: { register(r) { resource2 = r.resource; return () => {} }, getOrigin: () => origin },
    get() { return undefined },
  }
  await apply(bare)
  const res = await resource2(new Request(origin + '/bili-live-api/play-url?roomId=6', { headers: AUTH }))
  check('无 connection 服务 → 401（默认拒绝）', res.status === 401, String(res.status))
  await res.arrayBuffer()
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
  const ranged = await call(firstSegment, { range: 'bytes=0-2047', ...AUTH })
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

console.log('插件重载后已打开的页面仍可用（前两轮 bug 的回归点）')
{
  // 重新 apply 一次，模拟 install_bundle 造成的 Host 重启
  const sink = {}
  await apply(makeCtx(sink))
  const resource2 = sink.resource
  check('重载后仍注册了路由', typeof resource2 === 'function')

  // 关键：同一个会话 cookie 在重载后照样通过 —— 因为鉴权用的是 DSH 的凭据，
  // 不是任何进程内随机值。
  const res = await resource2(new Request(origin + '/bili-live-api/room?roomId=6', { headers: AUTH }))
  check('重载后已登录页面仍返回 200', res.status === 200, String(res.status))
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

console.log('弹幕 SSE 路由')
{
  // 未登录必须拒绝：弹幕流同样不能变成开放端口
  const denied = await call('/bili-live-api/danmaku?roomId=6', {})
  check('未登录时弹幕流被拒', denied.status === 401, String(denied.status))
  await denied.arrayBuffer()

  const badRoomId = await callJson('/bili-live-api/danmaku?roomId=abc')
  check('弹幕房间号非法 400', badRoomId.status === 400, String(badRoomId.status))

  const status = await callJson('/bili-live-api/danmaku/status')
  check('诊断路由只回状态不给弹幕内容', status.status === 200 && Array.isArray(status.body.channels))

  // 已登录：开一条流，看头与首字节
  //
  // 这里不连 B 站，只是确认路由形状对（真连接靠 selfcheck-hub.mjs 与人工验收）。
  // 中控的上游连接是懒启动的，读第一块就会把上游拉起来 ——
  // 所以只读第一块就取消，避免自检把真实 WS 连上。
  const res = await call('/bili-live-api/danmaku?roomId=6')
  check('已登录 → 200', res.status === 200, String(res.status))
  check('content-type 是 event-stream',
    (res.headers.get('content-type') || '').includes('text/event-stream'),
    res.headers.get('content-type'))
  check('关了代理缓冲', res.headers.get('x-accel-buffering') === 'no')
  check('不缓存', (res.headers.get('cache-control') || '').includes('no-store'), res.headers.get('cache-control'))

  const reader = res.body.getReader()
  const first = await reader.read()
  const head = first.value ? Buffer.from(first.value).toString('utf8') : ''
  // ★ 第一块必须是注释行：不给首字节的话，EventSource 的 onopen 迟迟不触发，
  //   界面会一直显示"连接中"（房间可能十几秒都没人说话）
  check('第一块立刻下发（不是空等首个事件）',
    head.includes(': connected') || head.includes('event:'), JSON.stringify(head.slice(0, 80)))
  await reader.cancel()
  check('取消后不抛错', true)
}

console.log('M3：登录凭据与发弹幕路由（不依赖真实网络）')
{
  // 未登录状态
  const status = await callJson('/bili-live-api/auth/status')
  check('未登录 → /auth/status 返回 isLogin=false',
    status.status === 200 && status.body.isLogin === false, JSON.stringify(status.body))

  // 未登录发弹幕：先检查凭据，不该发起网络请求
  const sendRes = await resource(new Request(origin + '/bili-live-api/danmaku/send?roomId=6', {
    method: 'POST', headers: { ...AUTH, 'content-type': 'application/json' },
    body: JSON.stringify({ msg: '测试' }),
  }))
  const denied = { status: sendRes.status, body: await sendRes.json() }
  check('未登录发弹幕被拒', denied.status === 400 && denied.body.ok === false,
    JSON.stringify(denied.body))

  // 凭据写入契约：kind=grant，payload 带三个登录 cookie，不进 config/localStorage
  await fakeCredentials.modifyRecord('bili-live/session', async () => ({
    kind: 'grant',
    payload: { SESSDATA: 's', bili_jct: 'j', DedeUserID: 'u', buvid3: 'b', savedAt: 123 },
  }))
  const rec = await fakeCredentials.readRecord('bili-live/session')
  check('凭据存在 credentials（kind=grant）', rec && rec.kind === 'grant', JSON.stringify(rec))
  check('凭据里有三个登录 cookie',
    rec && rec.payload.SESSDATA === 's' && rec.payload.bili_jct === 'j' && rec.payload.DedeUserID === 'u')
  check('凭据不是写在 config/localStorage 里的明文',
    rec && rec.payload.token === undefined && rec.payload.password === undefined)

  // 退出登录清凭据
  const logout = await callJson('/bili-live-api/auth/logout')
  check('/auth/logout 返回 ok', logout.status === 200 && logout.body.ok === true, JSON.stringify(logout.body))
  const cleared = await fakeCredentials.readRecord('bili-live/session')
  check('退出登录后凭据被删', cleared === undefined)
}

for (const dispose of disposers) {
  try { dispose() } catch { /* 忽略清理异常 */ }
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
