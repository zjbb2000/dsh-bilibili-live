/**
 * dsh-bili-live · 弹幕中枢（Host 半，Node / Electron 主进程）
 *
 * 职责：**一条**上游 WebSocket / 房间，按房间分桶广播给 N 个前端订阅者。
 *
 * 分层的理由（M1 的教训）：协议细节全在 `bili.js`（纯函数、可离线自检），
 * 这一层只管**连接生命周期**：引用计数、握手、心跳、重连、token 刷新。
 * 把两者混在一起，协议层的 bug 就只能靠"重装插件看弹幕滚不滚"来发现。
 *
 * 传输选择（偏离方案 §3.1 的 WebSocket，理由写在 dsh-bili-live-plan.md §3.1）：
 * Client ↔ Host 走 **SSE（text/event-stream）**，不是自建 WS 服务端。
 *   - `webServer.register` 的 resource 返回的 Response 本来就被 `writeResponse`
 *     逐块写出（`res.flushHeaders()` + `getReader()` 循环），流式是原生能力；
 *   - 自建 WS 服务端要么手写握手与帧解析（几百行易错代码），要么依赖 `ws` 包，
 *     而插件包无法可靠解析到 app.asar 里的那份 `ws`；
 *   - SSE 与普通路由**共用 `connection.requestRejection()` 那一套鉴权**，
 *     不必为 upgrade 请求单独造一套（方案 §1.11 的三次错误全在这里）。
 * 上游那一段仍然是真正的 WebSocket —— 那是 B 站要求的，Node 24 / Electron 44
 * 自带全局 `WebSocket`（undici），不需要装包。
 */

import {
  DANMAKU_UA,
  decodePackets,
  encodeAuth,
  encodeHeartbeat,
  fetchBuvid,
  fetchDanmuInfo,
  normalizeDanmaku,
  reconnectDelay,
  cookieHeader,
} from './bili.js'

/** 心跳间隔：60 秒不发会被踢，30 秒是官方参考实现的值。 */
const HEARTBEAT_MS = 30000

/** 静默超过这个时间就认为连接死了（服务端每 30 秒会回一次心跳）。 */
const SILENCE_LIMIT_MS = 75000

/** 单个订阅者最多积压多少条：慢了就丢旧的，不把内存当弹幕仓库。 */
const MAX_BACKLOG = 200

/**
 * 一个房间的上游连接 + 广播桶。
 *
 * 引用计数：第一个订阅者到来时连上游，最后一个走掉时断开。
 * 弹幕是一条永不结束的连接，没人看就必须停（§3.1）。
 */
class RoomChannel {
  constructor(roomId, hub) {
    this.roomId = roomId
    this.hub = hub
    this.handlers = new Set()
    this.ws = null
    this.attempt = 0
    this.reconnectTimer = null
    this.heartbeatTimer = null
    this.silenceTimer = null
    this.status = 'idle'
    this.detail = ''
    this.token = ''
    this.hosts = []
    this.buvid3 = ''
    this.wbiKeys = null
    this.lastMessageAt = 0
    this.closed = false
    this.liveState = null
    this.stats = { received: 0, dropped: 0, bytes: 0 }
    /**
     * 房间的「热闹度」观测（M6 导播台的输入）。
     *
     * 只统计**已经流进本进程**的弹幕，不额外连一条上游：
     *   - `slots`：最近 60 秒的秒级计数环（槽索引 = 秒 % 60）→ 瞬时热度与趋势；
     *   - `lastAt`：最后一条**普通弹幕**的时间（礼物/SC 不算「有人在聊」）；
     *   - `peak`：本次连接见到的最高秒计数，用来把不同体量的房间放同一把尺子上比。
     *
     * 为什么放在 Host 而不是前端：多格共享一条上游连接，每个前端各算一遍
     * 会因为"格子藏起来就停渲染"得到互不一致的答案，而导播台要拿它做比较。
     */
    this.heat = {
      // 60 个槽，每槽记「哪一秒 + 那一秒几条」。用 second % 60 定位，
      // 读的时候拿槽里的秒回头校验，跨圈的旧数据自动作废 —— 不用逐个清零。
      slots: Array.from({ length: 60 }, () => ({ second: -1, count: 0 })),
      lastAt: 0,
      peak: 0,
      total: 0,
    }
  }

  /** 广播一个事件给所有订阅者。 */
  broadcast(event, data) {
    for (const handler of this.handlers) {
      try {
        handler(event, data)
      } catch (e) {
        this.hub.warn('订阅者回调抛错：' + String((e && e.message) || e))
      }
    }
  }

  setStatus(status, detail) {
    if (this.status === status && this.detail === (detail || '')) return
    this.status = status
    this.detail = detail || ''
    this.broadcast('status', { state: status, detail: this.detail, attempt: this.attempt })
  }

  async start() {
    if (this.closed || this.ws) return
    // 已经有一次 start() 在飞（prepare 是异步的）。
    // 没有这个标记，第二个订阅者会在第一个还没建连时再喊一次 start()，
    // 结果是同一房间挂两条上游 —— 弹幕会重复，连接也不受引用计数管。
    if (this.starting) return
    if (this.handlers.size === 0) return
    this.starting = true
    try {
      this.setStatus(this.attempt === 0 ? 'connecting' : 'reconnecting')
      try {
        await this.prepare()
      } catch (e) {
        this.hub.warn('房间 ' + this.roomId + ' 初始化失败：' + String((e && e.message) || e))
        this.setStatus('error', String((e && e.message) || e))
        this.scheduleReconnect()
        return
      }
      if (this.closed || this.handlers.size === 0) return
      this.connect()
    } finally {
      this.starting = false
    }
  }

  /** 取 buvid 与弹幕网关配置；重连时（attempt > 0）强制刷新 token。 */
  async prepare() {
    if (!this.buvid3) {
      // buvid3 是进程级的，取一次就够；失败不致命（只是更容易被风控）
      try {
        const { buvid3 } = await this.hub.fetchBuvid()
        this.buvid3 = buvid3
      } catch (e) {
        this.hub.warn('取 buvid 失败（继续，但可能被风控）：' + String((e && e.message) || e))
      }
    }
    // ★ 普通断线也要刷新 token，不等鉴权被拒（§5.7）
    // M3：登录后带上 B 站 cookie，token 才会与真实 uid 绑定（昵称不再脱敏）。
    const info = await this.hub.fetchDanmuInfo(this.roomId, {
      buvid3: this.buvid3,
      ...(this.wbiKeys || {}),
      cookie: this.hub.credCookie(),
    })
    this.token = info.token
    this.hosts = info.hosts
  }

  connect() {
    const WebSocketImpl = this.hub.WebSocketImpl
    if (typeof WebSocketImpl !== 'function') {
      this.setStatus('error', '当前运行时不支持 WebSocket，无法接收弹幕')
      return
    }
    if (this.hosts.length === 0) {
      this.setStatus('error', '没有可用的弹幕网关')
      return
    }
    // 重连时轮换服务器，不要死磕同一台
    const index = this.attempt % this.hosts.length
    const host = this.hosts[index]
    const url = 'wss://' + host.host + ':' + host.wssPort + '/sub'

    let ws
    try {
      ws = new WebSocketImpl(url, { headers: { 'User-Agent': DANMAKU_UA } })
    } catch (e) {
      this.hub.warn('连接弹幕网关失败：' + String((e && e.message) || e))
      this.scheduleReconnect()
      return
    }
    this.ws = ws
    ws.binaryType = 'arraybuffer'
    this.setStatus(this.attempt === 0 ? 'connecting' : 'reconnecting',
      this.attempt === 0 ? '' : '第 ' + this.attempt + ' 次重连 · ' + host.host)

    ws.onopen = () => {
      if (this.closed || this.ws !== ws) return
      this.send(encodeAuth({
        roomId: Number(this.roomId),
        token: this.token,
        // M3：登录后用真实 uid；未登录仍是 0（昵称会被 B 站脱敏）
        uid: this.hub.uid || 0,
        buvid3: this.buvid3,
      }))
      // 还没收到 AUTH_REPLY 就说"已连接"是谎报（§6.1 类型一.3）
      this.setStatus('handshaking')
      this.armSilenceTimer()
    }

    ws.onmessage = (event) => {
      if (this.closed || this.ws !== ws) return
      this.lastMessageAt = Date.now()
      const bytes = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : event.data
      this.stats.bytes += bytes && bytes.byteLength ? bytes.byteLength : 0
      this.handleFrame(bytes, ws)
    }

    ws.onerror = () => {
      // 具体原因在 close / 静默超时里处理，这里不重复报错
    }

    ws.onclose = (event) => {
      if (this.ws !== ws) return
      this.ws = null
      this.clearTimers()
      if (this.closed) return
      this.hub.warn('房间 ' + this.roomId + ' 弹幕连接断开（code=' +
        (event && event.code) + '），准备重连')
      this.setStatus('reconnecting', '连接已断开，正在重连')
      this.scheduleReconnect()
    }
  }

  handleFrame(bytes, ws) {
    const decoded = decodePackets(bytes, {
      onWarn: (msg) => this.hub.warn('房间 ' + this.roomId + ' 拆包告警：' + msg),
    })
    if (decoded.auth) {
      if (decoded.auth.code === 0) {
        // ★ 必须等到 AUTH_REPLY 才算连上
        this.attempt = 0
        this.setStatus('connected')
        this.sendHeartbeat()
        this.startHeartbeat()
      } else {
        this.hub.warn('房间 ' + this.roomId + ' 鉴权被拒 code=' + decoded.auth.code + '，刷新 token 后重连')
        // 清掉 token，让下一次 prepare() 重新取（§5.7：不等鉴权被拒才刷新 ——
        // 这里是"被拒了"的补救，普通断线在 prepare() 里就已经刷新）
        this.token = ''
        this.closeSocket(ws)
        // attempt 只由 scheduleReconnect 递增，否则退避档位一次跳两级。
        // 鉴权被拒给 1 秒即可 —— token 已经清空，下一次 prepare() 会重新取。
        this.scheduleReconnect(1000)
      }
      return
    }
    if (decoded.popularity !== null) {
      this.broadcast('popularity', { popularity: decoded.popularity })
    }
    for (const raw of decoded.messages) {
      this.stats.received += 1
      const event = normalizeDanmaku(raw)
      if (!event) continue
      if (event.kind === 'live') this.liveState = true
      if (event.kind === 'preparing') this.liveState = false
      if (event.kind === 'danmaku') this.observeHeat()
      this.broadcast('danmaku', event)
    }
  }

  /** 记一条普通弹幕进热度环（礼物/SC 不代表"有人在聊"，不计入）。 */
  observeHeat() {
    const second = Math.floor(Date.now() / 1000)
    const heat = this.heat
    const slot = heat.slots[second % heat.slots.length]
    if (slot.second !== second) {
      slot.second = second
      slot.count = 0
    }
    slot.count = Math.min(65535, slot.count + 1)
    heat.lastAt = Date.now()
    heat.total += 1
    if (slot.count > heat.peak) heat.peak = slot.count
  }

  /**
   * 读当前热度快照。
   *
   * `perMinute` 是最近 60 秒的滑动和；`perSecond` 取最近 5 秒均值 ——
   * 用它做导播排序，才不会被一分钟前的一段爆发拖住。
   * `idleSec` 是距上一条弹幕的秒数，房间冷场时它比"每分钟几条"更早给出信号。
   */
  heatSnapshot() {
    const second = Math.floor(Date.now() / 1000)
    const heat = this.heat
    let perMinute = 0
    let recent = 0
    for (const slot of heat.slots) {
      const age = second - slot.second
      // 槽里记的秒比"一分钟前"还早，或者根本不是真实秒（-1），一律不算
      if (slot.second < 0 || age < 0 || age >= heat.slots.length) continue
      perMinute += slot.count
      if (age < 5) recent += slot.count
    }
    return {
      perMinute,
      perSecond: Math.round((recent / 5) * 10) / 10,
      idleSec: heat.lastAt ? Math.max(0, Math.round((Date.now() - heat.lastAt) / 1000)) : null,
      peak: heat.peak,
      total: heat.total,
    }
  }

  send(buffer) {
    const ws = this.ws
    if (!ws || ws.readyState !== 1) return
    try {
      ws.send(buffer)
    } catch (e) {
      this.hub.warn('发送弹幕包失败：' + String((e && e.message) || e))
    }
  }

  sendHeartbeat() {
    this.send(encodeHeartbeat())
  }

  startHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = setInterval(() => this.sendHeartbeat(), HEARTBEAT_MS)
    // Node 的定时器不该拖住进程退出
    if (typeof this.heartbeatTimer.unref === 'function') this.heartbeatTimer.unref()
  }

  /**
   * 静默看门狗。
   *
   * 只靠 `onclose` 会漏掉"半开连接"：TCP 还在、对端已经不推包也不回心跳，
   * 浏览器侧看起来一切正常，画面上的弹幕却停了。**弹幕停了没人能发现**，
   * 所以必须有这一层。
   */
  armSilenceTimer() {
    this.lastMessageAt = Date.now()
    if (this.silenceTimer) clearInterval(this.silenceTimer)
    this.silenceTimer = setInterval(() => {
      if (this.closed || !this.ws) return
      if (Date.now() - this.lastMessageAt < SILENCE_LIMIT_MS) return
      this.hub.warn('房间 ' + this.roomId + ' 弹幕连接静默超过 ' +
        Math.round(SILENCE_LIMIT_MS / 1000) + ' 秒，强制重连')
      this.closeSocket(this.ws)
      this.scheduleReconnect(1000)
    }, 15000)
    if (typeof this.silenceTimer.unref === 'function') this.silenceTimer.unref()
  }

  closeSocket(ws) {
    const target = ws || this.ws
    this.ws = null
    this.clearTimers()
    if (!target) return
    try {
      target.onclose = null
      target.onmessage = null
      target.onerror = null
      target.close()
    } catch { /* 忽略关闭期异常 */ }
  }

  clearTimers() {
    if (this.heartbeatTimer) { clearInterval(this.heartbeatTimer); this.heartbeatTimer = null }
    if (this.silenceTimer) { clearInterval(this.silenceTimer); this.silenceTimer = null }
  }

  /**
   * M3：登录/登出后强制重新握手。
   *
   * 原来的 token 与 uid 绑定，换身份后必须重取；直接断掉当前 WS 并清 token，
   * 让 start() 走一遍 prepare()。不重置 attempt —— 身份切换不是"连接失败"，
   * 不该白白抬高退避档位。
   */
  resetIdentity() {
    if (this.closed || this.handlers.size === 0) return
    this.closeSocket(this.ws)
    this.token = ''
    this.hosts = []
    // 若 start() 正在 prepare()，它会看到 handlers 仍在、继续用旧的 token 连；
    // 为避免竞态，清掉 starting 标记让下一次 start() 能重新 prepare。
    this.starting = false
    this.setStatus('reconnecting', '登录状态已变化，正在重新连接弹幕')
    void this.start()
  }

  scheduleReconnect(forcedDelayMs) {
    if (this.closed || this.handlers.size === 0) return
    if (this.reconnectTimer) return
    this.attempt += 1
    // ★ 单位陷阱：reconnectDelay() 返回的是**秒**（方案 §5.2 的公式就是这么写的），
    //   setTimeout 吃的是**毫秒**。忘了乘 1000 的表现是"疯狂重连"：
    //   每 5 毫秒重连一次，日志刷屏、对端风控、状态永远停在 handshaking。
    //   selfcheck-hub 里"断开后状态转 reconnecting"那条就是钉这个的。
    const delayMs = forcedDelayMs !== undefined
      ? Math.max(0, forcedDelayMs)
      : reconnectDelay(this.attempt, this.liveState === false) * 1000
    this.setStatus(this.liveState === false ? 'offline' : 'reconnecting',
      (this.liveState === false ? '房间未开播，' : '') +
      (delayMs >= 1000 ? Math.round(delayMs / 1000) + ' 秒后重试' : '立即重试'))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.closed || this.handlers.size === 0) return
      void this.start()
    }, delayMs)
    if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref()
  }

  /** 加一个订阅者；返回退订函数。 */
  add(handler) {
    this.handlers.add(handler)
    handler('status', { state: this.status, detail: this.detail, attempt: this.attempt })
    if (!this.ws && !this.reconnectTimer) void this.start()
    return () => {
      this.handlers.delete(handler)
      // 最后一个订阅者走了就停上游 —— 弹幕是永不结束的连接，没人看必须断
      if (this.handlers.size === 0) this.close()
    }
  }

  close() {
    this.closed = true
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null }
    this.closeSocket(this.ws)
    this.handlers.clear()
    // 已死的通道必须从中枢表里摘掉：否则每次换台都留一个再也连不上的空壳，
    // 房间表只增不减（M4 多路监控会把这个泄漏放大）。
    this.hub.forget(this.roomId, this)
  }
}

/**
 * 弹幕中枢：按房间维护上游连接，引用计数决定生死。
 */
export class DanmakuHub {
  constructor(options = {}) {
    this.channels = new Map()
    this.WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket
    this.fetchBuvid = options.fetchBuvid || fetchBuvid
    this.fetchDanmuInfo = options.fetchDanmuInfo || fetchDanmuInfo
    this.warn = options.warn || ((msg) => console.warn('[dsh-bili-live] ' + msg))
    this.disposed = false
    // ── M3：登录身份（凭据只从 Host 的 credentials 读，不落盘在这里）──
    this.cred = null
    this.uid = 0
  }

  /** 当前登录身份对应的 Cookie 头；未登录返回空串。 */
  credCookie() {
    return this.cred ? cookieHeader(this.cred) : ''
  }

  /**
   * 更新登录身份并让所有在跑的通道重连。
   *
   * token 与 uid 在 AUTH_REPLY 时绑定，换了身份必须重新握手，
   * 否则弹幕里会一直是旧身份（未登录时是 `*`，登录后会看到真实昵称）。
   * @param {object|null} cred 登录 cookie；null = 退出登录
   * @param {string|number} uid 真实 mid
   */
  setIdentity(cred, uid) {
    this.cred = cred || null
    this.uid = Number(uid) || 0
    for (const entry of this.channels.values()) {
      if (!entry.closed) entry.resetIdentity()
    }
  }

  channel(roomId) {
    const key = String(roomId)
    let entry = this.channels.get(key)
    // 关掉的通道不能再复用（closed 是终态），换一个新的
    if (!entry || entry.closed) {
      entry = new RoomChannel(key, this)
      this.channels.set(key, entry)
    }
    return entry
  }

  /** 通道自己要求注销时调用；只摘掉"还是它自己"的那一条。 */
  forget(roomId, entry) {
    if (this.channels.get(String(roomId)) === entry) this.channels.delete(String(roomId))
  }

  /**
   * 订阅一个房间的弹幕。
   *
   * @param {string} roomId
   * @param {(event: string, data: unknown) => void} handler
   * @returns {{close: () => void}}
   */
  subscribe(roomId, handler) {
    if (this.disposed) throw new Error('弹幕中枢已释放')
    const entry = this.channel(roomId)
    const remove = entry.add(handler)
    return { close: () => { remove() } }
  }

  stats() {
    const out = []
    for (const [roomId, entry] of this.channels) {
      out.push({
        roomId,
        status: entry.status,
        detail: entry.detail,
        subscribers: entry.handlers.size,
        attempts: entry.attempt,
        received: entry.stats.received,
        bytes: entry.stats.bytes,
        heat: entry.heatSnapshot(),
      })
    }
    return out
  }

  /**
   * 一个房间的热度快照，**没有订阅者时返回 null**。
   *
   * 返回 null 而不是 `{perSecond:0}`：导播台要区分"这房间没人说话"和
   * "这一格根本没收弹幕"，两者的处置完全相反（前者该换台，后者只是还没连上）。
   */
  heatOf(roomId) {
    const entry = this.channels.get(String(roomId))
    if (!entry || entry.closed) return null
    return entry.heatSnapshot()
  }

  dispose() {
    this.disposed = true
    for (const entry of this.channels.values()) entry.close()
    this.channels.clear()
  }
}

export { MAX_BACKLOG, HEARTBEAT_MS, SILENCE_LIMIT_MS }
