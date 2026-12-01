/**
 * 自检：弹幕协议层（纯离线，不连 B 站，不依赖 DSH 运行时）
 *
 *   node dev/selfcheck-danmaku.mjs            仅离线部分
 *   node dev/selfcheck-danmaku.mjs --network  额外跑真实 WBI / getDanmuInfo / WS 握手
 *
 * 为什么先写这个再写 UI：弹幕协议比取流复杂得多（WBI 签名、二进制包头、
 * 两种压缩、心跳时序）。靠"重装插件看弹幕有没有滚"调试会非常痛苦 ——
 * 协议层的失败在这里是红的，秒级反馈（§7.3）。
 */

import {
  BROWSER_UA,
  CMD_ALLOWLIST,
  HEADER_SIZE,
  OP,
  PROTOVER,
  decodePackets,
  encodeAuth,
  encodeHeartbeat,
  encodePacket,
  mixinKey,
  normalizeDanmaku,
  reconnectDelay,
  signWbi,
  wbiKeyFromUrl,
} from '../bili.js'

let failed = 0
function check(name, condition, detail) {
  if (condition) {
    console.log('  ✓ ' + name)
    return
  }
  failed += 1
  console.log('  ✗ ' + name + (detail === undefined ? '' : ' → ' + detail))
}

// 2026-12-01 实测取到的一对真 key（nav 未登录也返回 wbi_img）
const IMG_KEY = '7cd084941338484aae1ad9425b84077c'
const SUB_KEY = '4932caff0ff746eab6f01bf08b70ac45'
const KNOWN_MIXIN = 'ea1db124af3c7062474693fa704f4ff8'

console.log('WBI key 解析')
check('从图片 URL 取 imgKey', wbiKeyFromUrl('https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png') === IMG_KEY)
check('空值不炸', wbiKeyFromUrl('') === '')
check('mixinKey 长度 32', mixinKey(IMG_KEY, SUB_KEY).length === 32)
check('mixinKey 对已知 key 有已知值', mixinKey(IMG_KEY, SUB_KEY) === KNOWN_MIXIN, mixinKey(IMG_KEY, SUB_KEY))
check('subKey 缺失时长度不足（不静默补位）', mixinKey(IMG_KEY, '').length < 32)

console.log('WBI 签名（黄金样例，钉死算法）')
{
  const a = signWbi({ id: '6', type: 0 }, KNOWN_MIXIN, 1700000000)
  check('w_rid 与已知值一致', a.w_rid === 'ceeecf2633b9736fd3f7b7ea32d20085', a.w_rid)
  check('wts 用传入值而不是当前时间', a.wts === 1700000000, String(a.wts))
  check('query 里 wts 参与拼接', a.query === 'id=6&type=0&wts=1700000000', a.query)

  const b = signWbi({ type: 0, id: '6' }, KNOWN_MIXIN, 1700000000)
  check('参数按 key 升序（与插入顺序无关）', b.w_rid === a.w_rid, b.w_rid)

  const c = signWbi({ id: '6', type: 0, platform: 'web' }, KNOWN_MIXIN, 1700000000)
  check('多参数也有已知值', c.w_rid === 'bdb58043c961d4a162cfc680fa9a7824', c.w_rid)
  check('多参数的 query 也是升序', c.query === 'id=6&platform=web&type=0&wts=1700000000', c.query)

  // ★ 值里的 !'()* 要过滤掉，不是编码成 %21 之类
  const filtered = signWbi({ q: "don't!()*" }, KNOWN_MIXIN, 1700000000)
  check("值过滤 !'()*（不残留也不编码）", filtered.query === 'q=dont&wts=1700000000', filtered.query)

  // 空格走 encodeURIComponent → %20，不是 +
  const spaced = signWbi({ q: 'a b' }, KNOWN_MIXIN, 1700000000)
  check('空格编码为 %20', spaced.query.startsWith('q=a%20b&'), spaced.query)
}

console.log('二进制包头（16 字节，逐字段偏移）')
{
  const pkt = encodePacket({ uid: 0, roomid: 6, protover: 3, platform: 'web', type: 2, key: 'k' }, OP.AUTH)
  check('总长 = 16 + 包体', pkt.readUInt32BE(0) === pkt.length, String(pkt.readUInt32BE(0)))
  check('头长字段偏移 4，值 16', pkt.readUInt16BE(4) === 16)
  check('版本字段偏移 6，值 1（客户端一律普通 JSON）', pkt.readUInt16BE(6) === 1)
  check('操作码字段偏移 8，值 7（AUTH）', pkt.readUInt32BE(8) === OP.AUTH)
  check('序列号字段偏移 12，值 1', pkt.readUInt32BE(12) === 1)
  const body = JSON.parse(pkt.subarray(HEADER_SIZE).toString('utf8'))
  check('包体是 JSON', body.roomid === 6 && body.protover === 3)
  check('认证包不带 buvid 时没有该字段', body.buvid === undefined)

  const auth = encodeAuth({ roomId: 7734200, token: 'tok', buvid3: 'b3', uid: 0 })
  const authBody = JSON.parse(auth.subarray(HEADER_SIZE).toString('utf8'))
  check('encodeAuth 带 buvid', authBody.buvid === 'b3')
  check('encodeAuth 带 key', authBody.key === 'tok')
  check('encodeAuth 的 roomid 是数字', authBody.roomid === 7734200)
  check('encodeAuth 的 platform 是 web', authBody.platform === 'web')
  check('encodeAuth 的 type 是 2', authBody.type === 2)
  check('encodeAuth 的 protover 是 3（brotli）', authBody.protover === PROTOVER.BROTLI)

  const hb = encodeHeartbeat()
  // 心跳包体是 `{}`（2 字节），与参考实现 blivedm 的 _make_packet({}, HEARTBEAT) 一致
  check('心跳包 16 + 2 字节（包体是 {}）', hb.length === HEADER_SIZE + 2, String(hb.length))
  check('心跳包操作码是 2', hb.readUInt32BE(8) === OP.HEARTBEAT)
  check('心跳包总长写的是 18', hb.readUInt32BE(0) === HEADER_SIZE + 2, String(hb.readUInt32BE(0)))
  check('心跳包体是空对象', hb.subarray(HEADER_SIZE).toString('utf8') === '{}')
}

// ── 造包工具（自检内部用） ──
function packet(version, operation, body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '', 'utf8')
  const head = Buffer.alloc(HEADER_SIZE)
  head.writeUInt32BE(HEADER_SIZE + buf.length, 0)
  head.writeUInt16BE(HEADER_SIZE, 4)
  head.writeUInt16BE(version, 6)
  head.writeUInt32BE(operation, 8)
  head.writeUInt32BE(0, 12)
  return Buffer.concat([head, buf])
}

console.log('拆包：三种压缩版本')
{
  const plain = decodePackets(packet(PROTOVER.NORMAL, OP.SEND_MSG_REPLY, JSON.stringify({ cmd: 'DANMU_MSG', info: [] })))
  check('protover=0 纯 JSON 能解', plain.messages.length === 1 && plain.messages[0].cmd === 'DANMU_MSG')

  const { deflateSync, brotliCompressSync } = await import('node:zlib')
  const inner = packet(PROTOVER.NORMAL, OP.SEND_MSG_REPLY, JSON.stringify({ cmd: 'SEND_GIFT', data: {} }))
  const zlibPkt = packet(PROTOVER.DEFLATE, OP.SEND_MSG_REPLY, deflateSync(inner))
  const z = decodePackets(zlibPkt)
  check('protover=2 zlib 能解', z.messages.length === 1 && z.messages[0].cmd === 'SEND_GIFT')

  const brPkt = packet(PROTOVER.BROTLI, OP.SEND_MSG_REPLY, brotliCompressSync(inner))
  const br = decodePackets(brPkt)
  check('protover=3 brotli 能解', br.messages.length === 1 && br.messages[0].cmd === 'SEND_GIFT')

  // ★ 包头套包头：压缩后的 payload 里又是完整包序列
  const multi = Buffer.concat([
    packet(PROTOVER.NORMAL, OP.SEND_MSG_REPLY, JSON.stringify({ cmd: 'DANMU_MSG' })),
    packet(PROTOVER.NORMAL, OP.SEND_MSG_REPLY, JSON.stringify({ cmd: 'GUARD_BUY' })),
  ])
  const nested = packet(PROTOVER.BROTLI, OP.SEND_MSG_REPLY, brotliCompressSync(multi))
  const n = decodePackets(nested)
  check('包头套包头能递归拆开', n.messages.length === 2, String(n.messages.length))
  check('递归后顺序保持', n.messages[0].cmd === 'DANMU_MSG' && n.messages[1].cmd === 'GUARD_BUY')
  check('递归后 packets 计数包含内层', n.packets >= 3, String(n.packets))
}

console.log('拆包：同一条消息里多个包首尾相接')
{
  const two = Buffer.concat([
    packet(PROTOVER.NORMAL, OP.SEND_MSG_REPLY, JSON.stringify({ cmd: 'A' })),
    packet(PROTOVER.NORMAL, OP.SEND_MSG_REPLY, JSON.stringify({ cmd: 'B' })),
    packet(PROTOVER.NORMAL, OP.SEND_MSG_REPLY, JSON.stringify({ cmd: 'C' })),
  ])
  const r = decodePackets(two)
  check('三个包都被拆出来', r.messages.length === 3, String(r.messages.length))
  check('顺序正确', r.messages.map((m) => m.cmd).join(',') === 'A,B,C')
}

console.log('拆包：其它操作码')
{
  const hbReply = Buffer.alloc(HEADER_SIZE + 8)
  hbReply.writeUInt32BE(HEADER_SIZE + 8, 0)
  hbReply.writeUInt16BE(HEADER_SIZE, 4)
  hbReply.writeUInt16BE(PROTOVER.HEARTBEAT, 6)
  hbReply.writeUInt32BE(OP.HEARTBEAT_REPLY, 8)
  hbReply.writeUInt32BE(12345, HEADER_SIZE)
  const hr = decodePackets(hbReply)
  check('op=3 心跳回复解析出人气值', hr.popularity === 12345, String(hr.popularity))
  check('op=3 不产生业务消息', hr.messages.length === 0)

  const authReply = decodePackets(packet(PROTOVER.NORMAL, OP.AUTH_REPLY, JSON.stringify({ code: 0 })))
  check('op=8 AUTH_REPLY 解析出 code', authReply.auth && authReply.auth.code === 0, JSON.stringify(authReply.auth))
  check('op=8 不产生业务消息', authReply.messages.length === 0)

  const handshake = decodePackets(packet(PROTOVER.NORMAL, OP.HANDSHAKE_REPLY, 'x'))
  check('未知/无关操作码静默丢弃', handshake.messages.length === 0 && handshake.warnings.length === 0)
}

console.log('拆包：坏数据不能炸掉整条连接')
{
  // 半截包：总长说 200，实际只有 20
  const broken = Buffer.alloc(HEADER_SIZE + 4)
  broken.writeUInt32BE(200, 0)
  broken.writeUInt16BE(HEADER_SIZE, 4)
  broken.writeUInt16BE(PROTOVER.NORMAL, 6)
  broken.writeUInt32BE(OP.SEND_MSG_REPLY, 8)
  const r = decodePackets(broken)
  check('半截包不抛错', true)
  check('半截包给出告警', r.warnings.length === 1, JSON.stringify(r.warnings))

  const notJson = decodePackets(packet(PROTOVER.NORMAL, OP.SEND_MSG_REPLY, 'not json at all'))
  check('包体不是 JSON 时不抛错', notJson.messages.length === 0)
  check('包体不是 JSON 时有告警', notJson.warnings.length === 1, JSON.stringify(notJson.warnings))

  const badZip = decodePackets(packet(PROTOVER.BROTLI, OP.SEND_MSG_REPLY, Buffer.from('garbage')))
  check('解压失败不抛错', badZip.messages.length === 0)
  check('解压失败有告警', badZip.warnings.length === 1, JSON.stringify(badZip.warnings))

  const empty = decodePackets(Buffer.alloc(0))
  check('空 buffer 安全', empty.messages.length === 0 && empty.auth === null)
}

console.log('白名单与归一化')
{
  check('白名单含 DANMU_MSG', CMD_ALLOWLIST.includes('DANMU_MSG'))
  check('白名单不含 INTERACT_WORD_V2（不做 protobuf）', !CMD_ALLOWLIST.includes('INTERACT_WORD_V2'))
  check('白名单不含 ONLINE_RANK_V3（不做 protobuf）', !CMD_ALLOWLIST.includes('ONLINE_RANK_V3'))

  const dm = normalizeDanmaku({
    cmd: 'DANMU_MSG:4:0:2:2:2:0',
    info: [
      [0, 1, 25, 16777215, 1700000000000, 12345, 0, 'crc', 0, 0, 0, '', 0, {}, {}, {}],
      '你好世界',
      [100, '观众甲', 1, 0, 0, 10000, 0, ''],
      [21, '勋章名', '主播', 123, 6067854, 0],
      [13, 0, 1000, '>50000'],
      [],
      '',
      3,
    ],
  })
  check('DANMU_MSG 归一化出文本', dm && dm.text === '你好世界', dm && dm.text)
  check('kind 是 danmaku', dm && dm.kind === 'danmaku')
  check('颜色是数字', dm && dm.color === 16777215, dm && String(dm.color))
  check('舰长等级来自 info[7]', dm && dm.guardLevel === 3, dm && String(dm.guardLevel))
  check('用户名来自 info[2][1]', dm && dm.uname === '观众甲', dm && dm.uname)
  check('勋章名来自 info[3][1]', dm && dm.medalName === '勋章名', dm && dm.medalName)
  check('带后缀的 cmd 也能识别', dm !== null)

  const gift = normalizeDanmaku({ cmd: 'SEND_GIFT', data: { giftName: '辣条', num: 5, uname: '甲', uid: 1, price: 100, coin_type: 'silver', total_coin: 500, guard_level: 0, timestamp: 1700000000 } })
  check('SEND_GIFT 归一化', gift && gift.kind === 'gift' && gift.giftName === '辣条' && gift.num === 5)

  const sc = normalizeDanmaku({ cmd: 'SUPER_CHAT_MESSAGE', data: { id: 9, uid: 2, message: 'SC 内容', price: 30, user_info: { uname: '乙', guard_level: 2 }, background_color: '#edf5ff', start_time: 1700000000, end_time: 1700000060 } })
  check('SUPER_CHAT_MESSAGE 归一化', sc && sc.kind === 'superchat' && sc.text === 'SC 内容' && sc.price === 30)

  const del = normalizeDanmaku({ cmd: 'SUPER_CHAT_MESSAGE_DELETE', data: { ids: [9, 10] } })
  check('SUPER_CHAT_MESSAGE_DELETE 归一化', del && del.kind === 'superchat-delete' && del.ids.length === 2)

  const guard = normalizeDanmaku({ cmd: 'GUARD_BUY', data: { uid: 3, username: '丙', guard_level: 3, num: 1, gift_name: '舰长' } })
  check('GUARD_BUY 归一化', guard && guard.kind === 'guard' && guard.guardLevel === 3)

  check('白名单外的 INTERACT_WORD_V2 被丢弃且不抛错', normalizeDanmaku({ cmd: 'INTERACT_WORD_V2', data: { pb: '...' } }) === null)
  check('白名单外的 ONLINE_RANK_V3 被丢弃', normalizeDanmaku({ cmd: 'ONLINE_RANK_V3', data: {} }) === null)
  check('垃圾输入返回 null', normalizeDanmaku(null) === null && normalizeDanmaku('x') === null)
  check('LIVE / PREPARING 归一化', normalizeDanmaku({ cmd: 'LIVE' }).kind === 'live' && normalizeDanmaku({ cmd: 'PREPARING' }).kind === 'preparing')
}

console.log('重连退避（§5.2）')
{
  check('第 1 次 5 秒', reconnectDelay(1) === 5)
  check('第 2 次 10 秒', reconnectDelay(2) === 10)
  check('第 3 次 20 秒', reconnectDelay(3) === 20)
  check('封顶 60 秒', reconnectDelay(10) === 60)
  check('直播已结束时不指数退避', reconnectDelay(9, true) === 5)
  check('attempt=0 当成 1', reconnectDelay(0) === 5)
}

if (process.argv.includes('--network')) {
  const { fetchBuvid, fetchDanmuInfo, fetchRoomInfo } = await import('../bili.js')
  console.log('真实链路（未登录）')
  try {
    const { buvid3, buvid4 } = await fetchBuvid()
    check('取到 buvid3', buvid3.length > 10, buvid3)
    check('取到 buvid4', buvid4.length > 10)

    const room = await fetchRoomInfo('6')
    check('房间号归一化', Number(room.room_id) === 7734200, String(room.room_id))

    const info = await fetchDanmuInfo(String(room.room_id), { buvid3 })
    check('getDanmuInfo 未登录也能拿到 token', info.token.length > 20, String(info.token.length))
    check('host_list 非空', info.hosts.length > 0, String(info.hosts.length))
    check('host 带 wss_port', info.hosts[0].wssPort > 0, String(info.hosts[0].wssPort))

    // 真实握手：必须等到 AUTH_REPLY 才算连上
    const host = info.hosts[0]
    const ws = new WebSocket('wss://' + host.host + ':' + host.wssPort + '/sub', { headers: { 'User-Agent': BROWSER_UA } })
    ws.binaryType = 'arraybuffer'
    const outcome = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ code: -999, note: '超时' }), 12000)
      let warned = 0
      ws.onopen = () => {
        ws.send(encodeAuth({ roomId: Number(room.room_id), token: info.token, buvid3 }))
        ws.send(encodeHeartbeat())
      }
      ws.onmessage = (event) => {
        const decoded = decodePackets(new Uint8Array(event.data), {
          onWarn: (msg) => { warned += 1; console.log('    · 拆包告警：' + msg) },
        })
        if (decoded.auth) {
          clearTimeout(timer)
          try { ws.close() } catch { /* 忽略 */ }
          resolve({ code: decoded.auth.code, warned })
        }
      }
      ws.onerror = () => { clearTimeout(timer); resolve({ code: -998, note: '连接错误' }) }
    })
    check('WS 握手拿到 AUTH_REPLY code=0', outcome.code === 0, JSON.stringify(outcome))
    check('真实数据拆包零告警', (outcome.warned || 0) === 0, String(outcome.warned))
  } catch (e) {
    check('真实链路', false, String((e && e.message) || e))
  }
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
