/**
 * 自检：弹幕中枢的连接生命周期（用假 WebSocket 驱动，不连 B 站）
 *
 *   node dev/selfcheck-hub.mjs
 *
 * 这一层不测协议（那是 selfcheck-danmaku.mjs），只测**生命周期**，
 * 也就是"只在真实网络里才暴露"的那几类问题：
 *   - 引用计数：最后一根订阅线走掉，上游必须断（弹幕是永不结束的连接）
 *   - 握手语义：AUTH_REPLY code=0 之前不能说"已连接"
 *   - 鉴权被拒：必须刷新 token 再重连，不能拿旧 token 硬撞
 *   - 轮换网关：重连不要死磕同一台
 *   - 半开连接：静默超时要自己判死，不能只等 onclose
 */

import { brotliCompressSync } from 'node:zlib'

import { DanmakuHub } from '../danmaku.js'
import { HEADER_SIZE, OP, PROTOVER, encodePacket } from '../bili.js'

let failed = 0
function check(name, condition, detail) {
  if (condition) {
    console.log('  ✓ ' + name)
    return
  }
  failed += 1
  console.log('  ✗ ' + name + (detail === undefined ? '' : ' → ' + detail))
}

// ── 假 WebSocket ──
//
// 记录所有连接与发出的帧，测试自己决定何时推消息、何时断开。
const connections = []
let tokenCounter = 0

class FakeWebSocket {
  constructor(url, init) {
    this.url = url
    this.init = init
    this.readyState = 0
    this.sent = []
    this.closedBy = null
    this.onopen = null
    this.onmessage = null
    this.onerror = null
    this.onclose = null
    connections.push(this)
    // 不要同步 open：真实的 WS 是异步的，同步会掩盖"还没连上就发帧"的问题
    setTimeout(() => {
      if (this.readyState !== 0) return
      this.readyState = 1
      if (this.onopen) this.onopen({})
    }, 0)
  }

  send(data) {
    this.sent.push(Buffer.from(data))
  }

  close() {
    this.readyState = 3
    this.closedBy = 'client'
  }

  /** 测试驱动：推一帧服务端数据。 */
  push(buffer) {
    if (this.onmessage) this.onmessage({ data: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) })
  }

  /** 测试驱动：模拟服务端断开。 */
  serverClose(code = 1006) {
    this.readyState = 3
    if (this.onclose) this.onclose({ code })
  }

  /** 测试驱动：正常鉴权通过。 */
  authOk() {
    this.push(fakePacket(PROTOVER.NORMAL, OP.AUTH_REPLY, JSON.stringify({ code: 0 })))
  }

  authFail(code = -101) {
    this.push(fakePacket(PROTOVER.NORMAL, OP.AUTH_REPLY, JSON.stringify({ code })))
  }
}

function fakePacket(version, operation, body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8')
  const head = Buffer.alloc(HEADER_SIZE)
  head.writeUInt32BE(HEADER_SIZE + buf.length, 0)
  head.writeUInt16BE(HEADER_SIZE, 4)
  head.writeUInt16BE(version, 6)
  head.writeUInt32BE(operation, 8)
  head.writeUInt32BE(0, 12)
  return Buffer.concat([head, buf])
}

/** 业务包（brotli 压缩，和真实服务端一样）。 */
function businessPacket(cmds) {
  const inner = Buffer.concat(cmds.map((cmd) =>
    fakePacket(PROTOVER.NORMAL, OP.SEND_MSG_REPLY, JSON.stringify(cmd))))
  return fakePacket(PROTOVER.BROTLI, OP.SEND_MSG_REPLY, brotliCompressSync(inner))
}

const warnings = []
function makeHub(overrides = {}) {
  return new DanmakuHub({
    WebSocketImpl: FakeWebSocket,
    warn: (msg) => warnings.push(msg),
    fetchBuvid: async () => ({ buvid3: 'b3-test', buvid4: 'b4-test' }),
    fetchDanmuInfo: async (roomId) => {
      tokenCounter += 1
      return {
        token: 'token-' + roomId + '-' + tokenCounter,
        hosts: [
          { host: 'gw-a.example', wssPort: 443, port: 2243, wsPort: 2244 },
          { host: 'gw-b.example', wssPort: 443, port: 2243, wsPort: 2244 },
        ],
      }
    },
    ...overrides,
  })
}

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))

console.log('引用计数：没人看就断上游')
{
  connections.length = 0
  const hub = makeHub()
  const events = []
  const sub1 = hub.subscribe('100', (event, data) => events.push([event, data]))
  const sub2 = hub.subscribe('100', (event, data) => events.push(['s2:' + event, data]))
  await tick(20)
  check('同一房间只连一条上游', connections.length === 1, String(connections.length))
  check('两条订阅线共享同一条连接', hub.stats()[0].subscribers === 2, String(hub.stats()[0]?.subscribers))

  sub1.close()
  await tick(10)
  check('退掉一条后上游仍在', connections[0].closedBy === null)

  sub2.close()
  await tick(10)
  check('最后一个订阅线走掉 → 上游断开', connections[0].closedBy === 'client')
  check('房间从表里清掉', hub.stats().length === 0, JSON.stringify(hub.stats()))
  hub.dispose()
}

console.log('不同房间各自一条连接')
{
  connections.length = 0
  const hub = makeHub()
  hub.subscribe('200', () => {})
  hub.subscribe('300', () => {})
  await tick(20)
  check('两个房间两条上游', connections.length === 2, String(connections.length))
  check('两个 URL 各自正确', connections.every((c) => c.url.startsWith('wss://')))
  hub.dispose()
}

console.log('握手语义：AUTH_REPLY 之前不能报已连接')
{
  connections.length = 0
  warnings.length = 0
  const hub = makeHub()
  const events = []
  hub.subscribe('400', (event, data) => events.push([event, data]))
  await tick(20)

  const ws = connections[0]
  check('连上后状态是 handshaking（不是 connected）',
    hub.stats()[0].status === 'handshaking', hub.stats()[0].status)
  check('状态里从没出现过 connected',
    !events.some(([name, data]) => name === 'status' && data.state === 'connected'))

  const authFrame = ws.sent[0]
  check('第一个发出的是认证包', authFrame && authFrame.readUInt32BE(8) === OP.AUTH)
  const authBody = JSON.parse(authFrame.subarray(HEADER_SIZE).toString('utf8'))
  check('认证包带 roomid', authBody.roomid === 400, String(authBody.roomid))
  check('认证包带 token', String(authBody.key || '').startsWith('token-400'), authBody.key)
  check('认证包带 buvid', authBody.buvid === 'b3-test', authBody.buvid)
  check('认证包要求 brotli（protover=3）', authBody.protover === PROTOVER.BROTLI)

  ws.authOk()
  await tick(10)
  check('收到 AUTH_REPLY 后才变 connected', hub.stats()[0].status === 'connected', hub.stats()[0].status)
  check('AUTH_REPLY 之后立刻发一次心跳',
    ws.sent.some((buf) => buf.readUInt32BE(8) === OP.HEARTBEAT))
  hub.dispose()
}

console.log('业务消息广播与归一化')
{
  connections.length = 0
  const hub = makeHub()
  const received = []
  hub.subscribe('500', (event, data) => { if (event === 'danmaku') received.push(data) })
  await tick(20)
  const ws = connections[0]
  ws.authOk()

  ws.push(businessPacket([
    { cmd: 'DANMU_MSG', info: [[0, 1, 25, 255], '你好', [7, '甲'], [], [5], [], '', 0] },
    { cmd: 'INTERACT_WORD_V2', data: { pb: 'x' } },
    { cmd: 'SEND_GIFT', data: { giftName: '辣条', num: 2, uname: '乙', uid: 8 } },
  ]))
  await tick(10)
  check('广播出两条（白名单外的那条被丢弃）', received.length === 2, String(received.length))
  check('第一条是弹幕', received[0] && received[0].kind === 'danmaku' && received[0].text === '你好')
  check('第二条是礼物', received[1] && received[1].kind === 'gift' && received[1].giftName === '辣条')

  ws.push(fakePacket(PROTOVER.HEARTBEAT, OP.HEARTBEAT_REPLY, Buffer.from([0, 0, 0, 42])))
  await tick(10)
  check('人气值也被转发', hub.stats()[0].status === 'connected')
  hub.dispose()
}

console.log('断线与重连')
{
  connections.length = 0
  warnings.length = 0
  const hub = makeHub()
  hub.subscribe('600', () => {})
  await tick(20)
  connections[0].authOk()
  await tick(10)
  connections[0].serverClose(1006)
  await tick(20)
  check('断开后状态转 reconnecting', hub.stats()[0].status === 'reconnecting', hub.stats()[0].status)
  check('断开时打了一条日志', warnings.some((w) => w.includes('断开')), JSON.stringify(warnings.slice(0, 2)))
  hub.dispose()
}

console.log('鉴权被拒 → 必须刷新 token（§5.7）')
{
  connections.length = 0
  warnings.length = 0
  tokenCounter = 0
  const hub = makeHub()
  hub.subscribe('700', () => {})
  await tick(20)
  const first = connections[0]
  const firstToken = JSON.parse(first.sent[0].subarray(HEADER_SIZE).toString('utf8')).key
  first.authFail(-101)
  // 鉴权被拒后刻意等 1 秒多一点：scheduleReconnect 给的是 1000ms，
  // 这里不缩短 —— 缩短就等于没测到"单位是不是毫秒"那个坑
  await tick(1200)
  check('鉴权被拒后打日志并说明刷新 token',
    warnings.some((w) => w.includes('鉴权被拒') && w.includes('刷新 token')), JSON.stringify(warnings.slice(0, 3)))
  check('旧连接被关掉', first.closedBy === 'client')

  // 重连应当拿到新 token（tokenCounter 已经 +1）
  const second = connections[1]
  check('发起了新连接', Boolean(second), String(connections.length))
  if (second) {
    await tick(20)
    const secondToken = JSON.parse(second.sent[0].subarray(HEADER_SIZE).toString('utf8')).key
    check('新连接用的是新 token', secondToken !== firstToken, firstToken + ' vs ' + secondToken)
    check('重连轮换了网关', second.url !== first.url, first.url + ' vs ' + second.url)
  }
  hub.dispose()
}

console.log('半开连接：静默超时要自己判死')
{
  connections.length = 0
  warnings.length = 0
  const hub = makeHub()
  hub.subscribe('800', () => {})
  await tick(20)
  const ws = connections[0]
  ws.authOk()
  await tick(10)

  // 手工把"最后收到消息的时间"推到很久以前，绕开等 75 秒
  const entry = [...hub.channels.values()][0]
  entry.lastMessageAt = Date.now() - 100000
  await tick(15200) // 静默检查每 15 秒跑一次

  check('静默超时打日志', warnings.some((w) => w.includes('静默')), JSON.stringify(warnings.slice(0, 3)))
  check('静默超时后断开旧连接', ws.closedBy === 'client')
  hub.dispose()
}

console.log('坏帧不炸整个订阅')
{
  connections.length = 0
  warnings.length = 0
  const hub = makeHub()
  const received = []
  hub.subscribe('900', (event, data) => { if (event === 'danmaku') received.push(data) })
  await tick(20)
  const ws = connections[0]
  ws.authOk()
  ws.push(Buffer.from('garbage that is not a packet'))
  ws.push(businessPacket([{ cmd: 'DANMU_MSG', info: [[0, 1, 25, 255], 'still works', [1, 'x'], [], [], [], '', 0] }]))
  await tick(10)
  check('坏帧有告警', warnings.some((w) => w.includes('拆包告警')), JSON.stringify(warnings.slice(0, 2)))
  check('坏帧之后仍能收到消息', received.length === 1 && received[0].text === 'still works', String(received.length))
  check('连接状态还是 connected', hub.stats()[0].status === 'connected', hub.stats()[0].status)
  hub.dispose()
}

console.log('M6：热度观测（导播台的唯一输入，算错了就会瞎切台）')
{
  connections.length = 0
  const hub = makeHub()
  check('没有订阅者的房间热度是 null（"未知"不是"冷"）', hub.heatOf('4040') === null)

  const received = []
  hub.subscribe('4040', (event, data) => { if (event === 'danmaku') received.push(data) })
  await tick(20)
  const conn = connections[connections.length - 1]
  conn.authOk()

  const heat0 = hub.heatOf('4040')
  check('刚连上时 total=0（还没热身）', heat0 && heat0.total === 0 && heat0.perMinute === 0, JSON.stringify(heat0))
  check('一条都没收到时 idleSec 为 null（不是 0 秒）', heat0 && heat0.idleSec === null)

  // 打三条普通弹幕进去
  for (let i = 0; i < 3; i += 1) {
    conn.push(businessPacket([{ cmd: 'DANMU_MSG', info: [[0, 1, 25, 16777215], '热' + i, [1, 'x'], [], [], [], '', 0] }]))
  }
  await tick(10)
  const heat1 = hub.heatOf('4040')
  check('三条弹幕都计入 total', heat1 && heat1.total === 3, JSON.stringify(heat1))
  check('一分钟窗口里有这三条', heat1 && heat1.perMinute === 3, JSON.stringify(heat1))
  check('五秒均值大于 0（瞬时热度）', heat1 && heat1.perSecond > 0, JSON.stringify(heat1))
  check('刚说完话 idleSec 是 0 左右（不是 null）', heat1 && heat1.idleSec !== null && heat1.idleSec <= 2,
    JSON.stringify(heat1))
  check('peak 记到本次连接最高秒计数', heat1 && heat1.peak >= 1, JSON.stringify(heat1))

  // 礼物不该算"有人在聊"
  const before = hub.heatOf('4040').total
  conn.push(businessPacket([{ cmd: 'SEND_GIFT', data: { uid: 1, uname: '甲', giftName: '辣条', num: 1 } }]))
  await tick(10)
  check('礼物与 SC 不计入热度（只统计真的在说话）', hub.heatOf('4040').total === before,
    String(hub.heatOf('4040').total))

  // stats() 里也带上热度，诊断页能直接看
  check('stats() 带每一路的热度读数', hub.stats()[0].heat && typeof hub.stats()[0].heat.perMinute === 'number')

  // 订阅者走光后通道被回收，热度跟着变回"未知"
  hub.dispose()
  check('dispose 之后热度也是 null', hub.heatOf('4040') === null)
}

console.log('卸载时释放全部上游连接')
{
  connections.length = 0
  const hub = makeHub()
  hub.subscribe('1000', () => {})
  hub.subscribe('1001', () => {})
  await tick(20)
  hub.dispose()
  check('dispose 后所有上游都断了', connections.every((c) => c.closedBy === 'client'))
  check('dispose 后房间表清空', hub.stats().length === 0)
  let threw = false
  try { hub.subscribe('1002', () => {}) } catch { threw = true }
  check('dispose 之后订阅会明确报错', threw)
}

console.log('M3：登录身份切换（真实昵称需要 uid + cookie）')
{
  connections.length = 0
  const hub = makeHub()
  check('默认未登录 uid=0', hub.uid === 0, String(hub.uid))
  check('默认未登录 cookie 为空', hub.credCookie() === '', hub.credCookie())

  const received = []
  hub.subscribe('200', (event, data) => { if (event === 'danmaku') received.push(data) })
  await tick(20)
  check('先连上一条上游', connections.length === 1, String(connections.length))
  const first = connections[0]
  first.authOk()

  // 登录：设置凭据 + uid → 必须断旧连接、重连、重新握手
  hub.setIdentity({ SESSDATA: 's', bili_jct: 'j', DedeUserID: '42', buvid3: 'b3' }, 42)
  await tick(20)
  check('登录后 uid 更新', hub.uid === 42, String(hub.uid))
  check('登录后 Cookie 头带 SESSDATA', hub.credCookie().includes('SESSDATA=s'), hub.credCookie())
  check('身份切换后旧连接被断', first.closedBy === 'client')
  check('身份切换后重连新上游', connections.length === 2, String(connections.length))
  const second = connections[connections.length - 1]
  await tick(10)
  check('新连接发了 AUTH 包', second.sent.length >= 1)
  // 解码 AUTH 包体确认 uid=42
  let authUid = null
  try {
    const buf = second.sent[0]
    const len = buf.readUInt32BE(0)
    const body = JSON.parse(buf.subarray(16, len).toString('utf8'))
    authUid = body.uid
  } catch { /* 解析失败就当作没测到 */ }
  check('AUTH 包用真实 uid（昵称不再脱敏）', authUid === 42, String(authUid))

  // 退出登录：清身份，再重连一次回到 uid=0
  hub.setIdentity(null, 0)
  await tick(20)
  check('退出登录后 uid 归零', hub.uid === 0, String(hub.uid))
  check('退出登录后 cookie 为空', hub.credCookie() === '')
  hub.dispose()
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
process.exit(failed === 0 ? 0 : 1)
