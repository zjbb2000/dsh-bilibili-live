/**
 * dsh-bili-live · Client half — M1
 *
 * M1 目标：出画面。
 *   - 房间号 → Host 取流 → <video> 播放（AVC + fMP4 + hls.js 是跨平台基线）
 *   - 运行时探测 HEVC；探测不到静默走 AVC，且下拉框如实反映实际用的编码
 *   - HEVC 解码失败 → 单向降级 AVC 并记住，不再重试
 *   - 三层看门狗（时间轴 / 画面 / 冻结恢复）
 *
 * 通信：fetch('/bili-live-api/...')，令牌来自 window.__DSH_BILI_LIVE__（Host 经 index injection 下发）。
 * hls.js 从 Host 自建路由加载 —— dsh-client-modules 的 ./assets/* 只服务图片扩展名，.js 必然 404。
 *
 * 导航与可见性：body 的 props 里没有 navigation，要用 slot 注入的 useTabInfo()
 * （见 dsh-bili-live-plan.md §1.5）。
 */

window.__ModuleLoader__.load({
  id: 'dsh-bili-live',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TAB_ID = 'dsh-bili-live'
    const KIND = 'bili-live'

    /** 路由前缀（Host 可经 index injection 覆盖；没有就用默认值）。 */
    const config = () => {
      const g = window.__DSH_BILI_LIVE__
      return { prefix: (g && g.prefix) || '/bili-live-api' }
    }

    /**
     * 调 Host 的 API。
     *
     * **不需要任何令牌**：鉴权走 DSH 自己的浏览器会话 cookie
     * （`dsh-auth-*`，浏览器会自动带上），Host 侧用
     * `ctx.connection.requestRejection()` 校验。
     *
     * 这修掉了之前两轮 bug 的根：自造令牌在插件重载后就失效，
     * 而 DSH 的 cookie 签名密钥持久化在 credentials 里，重载不受影响。
     */
    async function apiGet(path, params) {
      const { prefix } = config()
      const qs = new URLSearchParams(params || {})
      const res = await fetch(prefix + path + '?' + qs.toString(), {
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        let parsed = null
        try { parsed = JSON.parse(text) } catch { /* 非 JSON 响应 */ }
        if (res.status === 401 || res.status === 403 || (parsed && parsed.reason === 'unauthenticated')) {
          return {
            ok: false,
            unauthenticated: true,
            error: '这个页面没有通过 DSH 的登录校验。请从 DSH 主窗口重新打开，或刷新页面（⌘R / Ctrl+R）。',
          }
        }
        return parsed || { ok: false, error: 'HTTP ' + res.status + ' ' + text.slice(0, 120) }
      }
      return res.json().catch(() => ({ ok: false, error: '响应不是 JSON' }))
    }

    // 注意：宿主 webServer 的 resource 路由只接受 GET/HEAD，其它方法在到达
    // handler 之前就被拒为 405（dsh-host-webserver/src/index.ts:501）。
    // 所以发弹幕也用 GET + query string，msg 由 URLSearchParams 正确编码。

    // ── 样式：只用宿主主题 token，跟随明暗切换 ──
    const S = {
      root: {
        display: 'flex', flexDirection: 'column', gap: 8,
        position: 'relative', // M3：登录对话框用它做绝对定位锚点
        padding: 10, height: '100%', boxSizing: 'border-box',
        font: '12px/1.5 system-ui, -apple-system, sans-serif',
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-bg-layer-1)',
        // 浮窗被拉小时整列可滚，状态和错误文案不会被裁掉
        overflowY: 'auto',
      },
      row: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' },
      input: {
        flex: 1, minWidth: 64, height: 28, boxSizing: 'border-box',
        padding: '0 8px', borderRadius: 4,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      inputBad: {
        flex: 1, minWidth: 64, height: 28, boxSizing: 'border-box',
        padding: '0 8px', borderRadius: 4,
        border: '1px solid var(--dsw-alias-state-error-primary)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      /**
       * 主按钮用品牌色做前景 + 边框、普通层面做底，而不是品牌色填充 + 白字。
       * 原因：宿主没有「品牌色上的前景色」这类 token（`Theme.listTokens` 实测只有
       * label-primary/secondary、bg-base/layer-1/layer-2/overlay、border-l1/l2、
       * brand-primary、state-*、specific-sidebar-fill），
       * 硬写 #fff 会在亮色主题或品牌色变浅时不可读。
       */
      btn: {
        height: 28, boxSizing: 'border-box',
        padding: '0 12px', borderRadius: 4, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      btnPrimary: {
        height: 28, boxSizing: 'border-box',
        padding: '0 12px', borderRadius: 4, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-brand-primary)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-brand-primary)',
        font: 'inherit',
      },
      select: {
        height: 28, boxSizing: 'border-box',
        padding: '0 6px', borderRadius: 4,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      // 高度跟随可用空间，最低 120px；root 可滚动，所以浮窗拉小时不会把状态裁没
      stage: {
        position: 'relative', flex: '1 1 auto', minHeight: 120, width: '100%',
        borderRadius: 6, overflow: 'hidden',
        background: '#000', // 视频黑边，属于画面本身而非主题
        border: '1px solid var(--dsw-alias-border-l1)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      },
      video: { width: '100%', height: '100%', objectFit: 'contain', display: 'block', background: '#000' },
      /**
       * 覆盖层本身不吃指针事件 —— 否则会把 <video controls> 的控制条一起挡住，
       * 用户在缓冲期间连暂停都点不到。只有里面的卡片允许点。
       */
      overlay: {
        position: 'absolute', inset: 0, display: 'flex', alignItems: 'center',
        justifyContent: 'center', textAlign: 'center', padding: 12,
        color: '#fff', background: 'rgba(0,0,0,.55)',
        pointerEvents: 'none',
      },
      overlayCard: {
        pointerEvents: 'auto', maxWidth: '100%', maxHeight: '100%',
        overflowY: 'auto', wordBreak: 'break-word',
      },
      // 缓冲态不盖黑屏，只给一个小提示，避免正常直播卡一下就以为崩了
      chip: {
        position: 'absolute', top: 8, left: 8, zIndex: 2,
        padding: '2px 8px', borderRadius: 999,
        background: 'rgba(0,0,0,.62)', color: '#fff',
        fontSize: 11, pointerEvents: 'none',
      },
      title: {
        fontSize: 12, fontWeight: 600, lineHeight: 1.4,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      },
      meta: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 },
      warn: { color: 'var(--dsw-alias-state-warn-primary)', fontSize: 11, lineHeight: 1.5 },
      err: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11, lineHeight: 1.5 },
      empty: {
        padding: '10px 12px', borderRadius: 6, textAlign: 'center',
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l1)',
        color: 'var(--dsw-alias-label-secondary)', fontSize: 11, lineHeight: 1.6,
      },
    }

    const QN_CHOICES = [[10000, '原画'], [400, '蓝光'], [250, '超清'], [150, '高清'], [80, '流畅']]
    // ─────────────── 模块级：所有路共享的东西 ───────────────
    /**
     * M4 多路监控：以前 `player` / `danmaku` 都是模块级单例，第二路会直接覆盖第一路。
     * 现在每路一个实例（`createChannel()`），这里只剩**所有路共享**的东西：
     *   - hls.js 脚本只加载一次（`window.Hls`）；
     *   - HEVC 能力探测按会话缓存（探测最长要等 2.4 秒，每路各测一遍不可接受）；
     *   - 弹幕开关偏好（localStorage）；
     *   - 纯函数。
     */
    let hlsLoading = null
    /** undefined = 还没测过；true/false = 会话级结论（同一台机器，各路共享） */
    let hevcSupportedCache

    /** 运行时探测 HEVC：isTypeSupported 可能谎报，必须真的 addSourceBuffer 一次。 */
    async function probeHevc() {
      if (typeof window.MediaSource === 'undefined') return false
      const candidates = ['video/mp4; codecs="hvc1.1.6.L120.90"', 'video/mp4; codecs="hev1.1.6.L120.90"']
      for (const type of candidates) {
        if (!window.MediaSource.isTypeSupported(type)) continue
        const ok = await new Promise((resolve) => {
          let settled = false
          const done = (value) => { if (!settled) { settled = true; resolve(value) } }
          try {
            const ms = new window.MediaSource()
            const url = URL.createObjectURL(ms)
            const timer = setTimeout(() => { URL.revokeObjectURL(url); done(false) }, 1200)
            ms.addEventListener('sourceopen', () => {
              try {
                ms.addSourceBuffer(type)
                clearTimeout(timer)
                URL.revokeObjectURL(url)
                done(true)
              } catch {
                clearTimeout(timer)
                URL.revokeObjectURL(url)
                done(false)
              }
            }, { once: true })
          } catch {
            done(false)
          }
        })
        if (ok) return true
      }
      return false
    }

    /** 会话级缓存的 HEVC 探测：各路共享同一个结论。 */
    async function hevcSupported() {
      if (hevcSupportedCache === undefined) hevcSupportedCache = await probeHevc()
      return hevcSupportedCache
    }

    /** 加载 hls.js（一次，所有路共享 window.Hls）。 */
    function loadHlsLib() {
      if (window.Hls) return Promise.resolve(window.Hls)
      if (hlsLoading) return hlsLoading
      const { prefix } = config()
      hlsLoading = new Promise((resolve, reject) => {
        const script = document.createElement('script')
        // 不带令牌：鉴权靠 DSH 的会话 cookie，浏览器自动带上
        script.src = prefix + '/asset/hls.min.js'
        script.async = true
        script.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('hls.js 已加载但无 Hls 全局')))
        script.onerror = () => reject(new Error('hls.js 脚本加载失败（路由问题或未通过登录校验）'))
        document.head.appendChild(script)
      }).catch((e) => {
        hlsLoading = null
        throw e
      })
      return hlsLoading
    }

    // ─────────────── 弹幕：常量与纯函数（所有路共享） ───────────────
    /**
     * 设计约束（全部来自 §6.1 的验收教训）：
     *   1. **覆盖层不吃指针事件**。canvas 是 `pointerEvents:'none'`，
     *      唯一可点的是右上角那颗开关按钮 —— 否则用户又点不到原生控制条。
     *   2. **不可见就停**。面板被折叠时 SSE 与 rAF 都要停，
     *      弹幕是一条永不结束的连接，比视频更该停。
     *   3. **状态由真实事件推进**。弹幕连上了但没 AUTH_REPLY 时显示"连接中"，
     *      不能一 open 就显示"已连接"。
     *   4. **动画用 requestAnimationFrame 的真实时间戳**驱动，不累加 delta
     *      （§5.6：累加 delta 在关闭垂直同步后会跑飞）。
     */
    const DANMAKU = {
      GAP: 24,            // 同轨最小水平间距（px）
      MAX: 80,            // 在飞上限；轨道满时丢弃新弹幕，不排队
      AREA: 0.45,         // 最多占画面高度的比例
      OPACITY: 0.92,
      TICKER_MS: 4200,    // 礼物 / 舰长 / SC 那条横幅停留时长
      TICKER_MAX: 3,
    }

    const DANMAKU_ENABLED_KEY = 'dsh-bili-live.danmaku-enabled'

    function readEnabledPref() {
      const s = store()
      if (s === null) return true
      const raw = s.getItem(DANMAKU_ENABLED_KEY)
      // 缺省是开。关掉之后必须靠那颗按钮重新打开 —— 按钮一直在，不会锁死。
      return raw !== '0'
    }

    function writeEnabledPref(value) {
      const s = store()
      if (s !== null) s.setItem(DANMAKU_ENABLED_KEY, value ? '1' : '0')
    }

    /**
     * 轨道是否可用（§5.6 的追尾判定）。
     *
     * 抽成纯函数是为了能离线自检 —— 这是这一段里唯一"算错了画面就乱"的部分。
     *
     * @param {Array} items 所有在飞弹幕（会只看同轨的）
     * @param {number} lane 目标轨道
     * @param {number} width 新弹幕宽度
     * @param {number} speed 新弹幕速度（px/s）
     * @param {number} span 画布宽度（新弹幕的起点）
     * @param {number} now 当前时间（ms）
     * @returns {boolean}
     */
    function laneAvailable(items, lane, width, speed, span, now) {
      const mine = items.filter((item) => item.lane === lane)
      for (const prev of mine) {
        const age = (now - prev.bornAt) / 1000
        const prevRight = span - prev.speed * age + prev.width
        // 新弹幕从 span 起步，gap 是它到前一条右边缘的距离
        const gap = span - prevRight
        if (gap < DANMAKU.GAP) return false
        // 追尾：后发的更快时，算前一条还要多久离场
        if (speed > prev.speed) {
          const catchUp = (gap - DANMAKU.GAP) / (speed - prev.speed)
          const prevRemain = prevRight / prev.speed
          if (catchUp < prevRemain) return false
        }
      }
      return true
    }

    /** 从 B 站十进制颜色转 CSS 颜色；越界就退回白。 */
    function danmakuColor(value, guardLevel) {
      // 舰长固定用醒目色，覆盖用户自选色（B 站自己也是这么做的）
      if (guardLevel === 1) return '#ffd76e'
      if (guardLevel === 2) return '#e8b6ff'
      if (guardLevel === 3) return '#9fd8ff'
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0 || n > 0xffffff) return '#ffffff'
      // 纯黑在深色画面里等于看不见，B 站也把它当默认白处理
      if (n === 0) return '#ffffff'
      return '#' + n.toString(16).padStart(6, '0')
    }

    /** 礼物 / 舰长 / SC 的横幅文案与配色（三种样式要能一眼分开）。 */
    function tickerEntry(event) {
      if (event.kind === 'gift') {
        return {
          tone: 'gift',
          text: event.uname + ' 送出 ' + event.giftName + ' ×' + event.num,
        }
      }
      if (event.kind === 'combo') {
        return { tone: 'gift', text: event.uname + ' 连击 ' + event.giftName + ' ×' + event.num }
      }
      if (event.kind === 'guard') {
        const name = { 1: '总督', 2: '提督', 3: '舰长' }[event.guardLevel] || '舰长'
        return { tone: 'guard', text: event.uname + ' 开通了 ' + name }
      }
      if (event.kind === 'superchat') {
        return {
          tone: 'superchat',
          text: (event.uname || '观众') + ' ¥' + event.price + '：' + event.text,
          id: event.id,
        }
      }
      return null
    }

    function fontSpec(size) {
      // 窄面板里用无衬线；字重加粗是为了压在画面上还能读
      return '600 ' + size + 'px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
    }

    function roundRect(ctx, x, y, width, height, radius) {
      const r = Math.min(radius, width / 2, height / 2)
      ctx.beginPath()
      ctx.moveTo(x + r, y)
      ctx.arcTo(x + width, y, x + width, y + height, r)
      ctx.arcTo(x + width, y + height, x, y + height, r)
      ctx.arcTo(x, y + height, x, y, r)
      ctx.arcTo(x, y, x + width, y, r)
      ctx.closePath()
    }

    // ─────────────── 每路一个实例：createChannel() ───────────────
    /**
     * M4 的核心改造点。
     *
     * 以前 `player` 是模块级单例（`const player = { video, hls, roomId, ... }`），
     * 第二个 tab 把 video 挂上去就覆盖第一路。现在**每路一个 channel**，
     * `PlayerBody` 用 `React.useRef` 持有它（React 只持有，不渲染它）：
     *
     *   - 播放器实例存在 React 之外 → keepMounted 切停靠 / 切会话时 hls 不重建；
     *   - 弹幕 canvas / SSE / rAF 也跟着这一路走，关掉这一路就全部释放；
     *   - `hevcBlocked` 是每路自己的（§5.4：HEVC 失败单向降级，按路记）；
     *   - `volume` 是每路自己的（`<video>` 元素天然隔离）。
     *
     * 返回的对象是一个带 `emit/subscribe` 的小状态机，逻辑照抄 M1~M3 的单例版本。
     */
    function createChannel() {
      const player = {
        video: null,
        hls: null,
        roomId: '',
        room: null,          // /room 的结果（标题、开播状态）
        stream: null,        // 当前已取到的流信息
        qn: 10000,
        codec: 0,            // 0=AVC 1=HEVC
        hevcBlocked: false,  // 单向降级：一旦 HEVC 解码失败，本路不再试
        gen: 0,              // 解析器代次：迟到的取流结果直接丢弃
        /** 取流期间压住 <video> 的事件，避免旧流把状态翻回 playing */
        suppressEvents: false,
        watchdog: null,
        /** 每路独立音量（0~1）。多路同开时用户要能把没在看的路单独调小 / 静音 */
        volume: 0.8,
        notes: [],
        subscribers: new Set(),

        emit(patch) {
          for (const fn of this.subscribers) fn(patch)
        },
        subscribe(fn) {
          this.subscribers.add(fn)
          return () => this.subscribers.delete(fn)
        },
        addNote(text) {
          if (!text || this.notes.includes(text)) return
          this.notes.push(text)
          this.emit({ note: this.notes.join(' · ') })
        },
        clearNotes() {
          this.notes = []
        },
        reset() {
          this.clearNotes()
          this.stream = null
          for (const fn of this.subscribers) {
            fn({ status: 'idle', stream: null, room: null, error: null, note: null, retryable: false, hevcBlocked: this.hevcBlocked })
          }
        },
      }

      function destroyHls() {
        if (player.hls) {
          try { player.hls.destroy() } catch { /* 忽略销毁期异常 */ }
          player.hls = null
        }
        if (player.video) {
          try { player.video.removeAttribute('src'); player.video.load() } catch { /* 忽略 */ }
        }
      }

      function stopWatchdog() {
        if (player.watchdog) {
          clearInterval(player.watchdog)
          player.watchdog = null
        }
      }

      /**
       * 看门狗：时间轴不前进 → 计数。
       * ≥2 周期报 buffering，≥6 周期（或画面连续两次同帧）判定卡死。
       */
      function startWatchdog(onStall) {
        stopWatchdog()
        let lastTime = -1
        let ticks = 0
        let frozen = 0
        player.watchdog = setInterval(() => {
          const video = player.video
          if (!video || !player.hls) return
          if (video.paused) { ticks = 0; frozen = 0; return }
          const time = video.currentTime
          if (time > lastTime + 0.01) {
            lastTime = time
            ticks = 0
            frozen = 0
            return
          }
          ticks += 1
          if (video.readyState >= 3) frozen += 1
          if (ticks === 2) player.emit({ status: 'buffering' })
          if (ticks >= 6 || frozen >= 2) {
            stopWatchdog()
            onStall(new Error('播放停滞（' + ticks + ' 秒未前进）'))
          }
        }, 1000)
      }

      /**
       * 取流 + 起播。
       *
       * 换台与换画质走不同路径：
       *   - 换台：立刻拆掉旧流（否则旧流会继续出声、旧元数据会挂在新房间上）
       *   - 换画质（同一房间）：旧画面留着，新流就绪才替换（§5.4）
       */
      async function play(roomId, qn, codec) {
        const video = player.video
        if (!video) return
        player.gen += 1
        const gen = player.gen
        const switchingRoom = player.roomId !== roomId
        player.roomId = roomId
        player.suppressEvents = true
        player.clearNotes()

        if (switchingRoom) {
          stopWatchdog()
          destroyHls()
          player.stream = null
          player.room = null
        }

        player.emit({
          status: 'resolving',
          stream: switchingRoom ? null : player.stream,
          room: switchingRoom ? null : player.room,
          error: null,
          note: null,
          retryable: false,
        })

        // 房间信息与取流并行；房间信息用于显示标题 / 未开播状态
        const roomPromise = apiGet('/room', { roomId }).catch(() => null)

        let wantCodec = codec
        if (wantCodec === 1) {
          if (player.hevcBlocked) {
            wantCodec = 0
            player.addNote('本路 HEVC 解码失败过，已固定使用 AVC')
          } else {
            // 探测结果按会话缓存（各路共享）：真的 addSourceBuffer 一次最长要等 2.4 秒
            const supported = await hevcSupported()
            if (gen !== player.gen) return
            if (!supported) {
              wantCodec = 0
              player.addNote('本机 MSE 不支持 HEVC，已自动使用 AVC')
            } else {
              player.addNote('HEVC 已启用')
            }
          }
        }
        if (gen !== player.gen) return

        const [data, roomData] = await Promise.all([
          apiGet('/play-url', { roomId, qn: String(qn), codec: String(wantCodec) }).catch((e) => ({
            ok: false, error: '取流请求失败：' + (e && e.message),
          })),
          roomPromise,
        ])
        if (gen !== player.gen) return // 迟到的结果直接丢弃

        const room = roomData && roomData.ok ? roomData.room : null
        if (room) player.emit({ room })

        if (!data.ok) {
          // 未开播是一个正常状态，不该显示成上游报错串
          if (room && room.live === false) {
            player.suppressEvents = false
            player.emit({
              status: 'offline',
              error: null,
              retryable: false,
              note: room.title ? '「' + room.title + '」当前未开播' : '该房间当前未开播',
            })
            return
          }
          player.suppressEvents = false
          if (data.unauthenticated) {
            // 重试没有意义 —— 这个页面没通过 DSH 的登录校验，只能从主窗口重开
            player.emit({ status: 'unauthenticated', error: data.error, retryable: false })
            return
          }
          player.emit({ status: 'error', error: data.error || '取流失败', retryable: true })
          return
        }

        const stream = data.stream
        player.qn = qn
        player.codec = wantCodec
        player.stream = stream

        if (stream.notes && stream.notes.length) player.addNote(stream.notes.join(' / '))
        // ★ 实际画质只认 current_qn：accept_qn 会谎报
        if (stream.qn < qn) {
          player.addNote('画质受限：请求 ' + qn + '，实际 ' + stream.qn + '（' + stream.qnLabel + '）')
        }

        // 下拉框要显示"实际拿到手的编码"，而不是用户点的那个。
        // HEVC 被探测否决或降级之后，这里会让 UI 跟着回到 AVC。
        player.emit({
          status: 'loading', stream,
          effectiveCodec: wantCodec,
          hevcBlocked: player.hevcBlocked,
          // false 表示这台机器压根不支持，下拉框据此把选项显示成"本机不支持"
          hevcSupported: hevcSupportedCache,
          error: null, retryable: false,
        })

        if (stream.format === 'flv') {
          player.suppressEvents = false
          player.emit({ status: 'error', error: 'FLV 需要 mpegts.js，M1 只接了 HLS；请换用 AVC 编码', retryable: true })
          return
        }

        try {
          const Hls = await loadHlsLib()
          if (gen !== player.gen) return

          if (player.hls) {
            try { player.hls.destroy() } catch { /* 忽略 */ }
            player.hls = null
          }

          if (Hls.isSupported()) {
            const hls = new Hls({
              liveSyncDurationCount: 3,
              maxBufferLength: 12,
              /**
               * 直播流伪装成 VOD 的问题：
               * B 站清单是滑动窗口（没有 EXT-X-ENDLIST），hls.js 默认会按当前窗口
               * 算出有限时长，原生控制条就显示成 `0:03 / 0:11` —— 看着像一段 11 秒的
               * 视频，还能拖进度条。打开这个选项把 mediaSource.duration 设成 Infinity，
               * 原生控制条就会显示 LIVE 并禁用拖动，才是直播该有的样子。
               */
              liveDurationInfinity: true,
              manifestLoadingTimeOut: 12000,
              levelLoadingTimeOut: 12000,
              fragLoadingTimeOut: 20000,
            })
            player.hls = hls
            hls.on(Hls.Events.ERROR, (_event, detail) => {
              if (gen !== player.gen) return
              const details = (detail && detail.details) || ''
              const type = detail && detail.type
              // HEVC 解码失败 → 单向降级并记住
              if ((type === 'mediaError' || details === 'bufferAppendError') && player.codec === 1 && !player.hevcBlocked) {
                player.hevcBlocked = true
                try { hls.destroy() } catch { /* 忽略 */ }
                player.hls = null
                player.emit({ status: 'reloading', hevcBlocked: true, effectiveCodec: 0 })

                player.addNote('HEVC 解码失败，已降级 AVC 并记住（本路不再尝试）')
                void play(roomId, qn, 0)
                return
              }
              if (!detail || !detail.fatal) return
              // 地址过期 / 网络中断 → 反应式重取，不做定时预刷新
              player.suppressEvents = false
              player.emit({ status: 'error', error: '播放中断：' + (details || 'unknown'), retryable: true })
            })
            hls.loadSource(stream.url)
            hls.attachMedia(video)
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              if (gen !== player.gen) return
              player.suppressEvents = false
              video.play().catch(() => {
                // 自动播放被拦：让用户自己点，但要说清原因
                player.suppressEvents = false
                player.emit({ status: 'paused', note: '浏览器拦截了自动播放，请点画面上的播放键' })
              })
            })
          } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            // Safari / WebKit：原生 HLS
            player.suppressEvents = false
            video.src = stream.url
            video.play().catch(() => {
              player.emit({ status: 'paused', note: '浏览器拦截了自动播放，请点画面上的播放键' })
            })
          } else {
            player.suppressEvents = false
            player.emit({ status: 'error', error: '当前浏览器既不支持 hls.js 也不支持原生 HLS', retryable: false })
            return
          }

          // ★ 音量是每路自己的：多路同开时，用户要能把没在看的路单独调小 / 静音
          video.volume = player.volume
          startWatchdog((e) => {
            player.suppressEvents = false
            player.emit({ status: 'error', error: e.message, retryable: true })
          })
        } catch (e) {
          if (gen === player.gen) {
            player.suppressEvents = false
            player.emit({ status: 'error', error: '起播失败：' + (e && e.message), retryable: true })
          }
        }
      }

      function stopPlayback() {
        player.gen += 1
        player.suppressEvents = false
        stopWatchdog()
        destroyHls()
        player.roomId = ''
        player.stream = null
        player.room = null
        player.reset()
      }

      return { player, play, stopPlayback }
    }

    // ─────────────── 每路一个实例：createDanmaku() ───────────────
    /**
     * 弹幕层跟着一路走。
     *
     * `enabled` 是这一路的唯一真相：按钮、canvas、SSE 三处都读它。
     * 开关偏好仍然存 localStorage（各路共享同一份），但**在飞内容、连接、
     * rAF 全是每路自己的** —— 关掉一路不会影响另一路。
     */
    function createDanmaku() {
      const danmaku = {
        enabled: readEnabledPref(),   // 各路共享偏好
        roomId: '',
        source: null,        // EventSource
        status: 'idle',      // idle | connecting | connected | reconnecting | offline | error | unauthenticated
        detail: '',
        popularity: 0,      // op=3 心跳回复里那个值：实测某些房间恒为 1，仅供参考，不上界面
        watched: '',        // WATCHED_CHANGE 的「N 万人看过」，这才是能看的数
        received: 0,
        dropped: 0,
        items: [],           // 在飞的滚动弹幕
        ticker: [],          // 底部横幅（礼物 / 舰长 / SC）
        canvas: null,
        ctx: null,
        stage: null,
        video: null,         // 这一路的 <video>，算内接矩形用
        raf: null,
        lastFrameAt: 0,
        fontSize: 16,
        content: { x: 0, y: 0, width: 0, height: 0 },
        observers: new Set(),

        emit(patch) {
          for (const fn of this.observers) fn(patch)
        },
        subscribe(fn) {
          this.observers.add(fn)
          return () => this.observers.delete(fn)
        },

        /** 清掉所有在飞内容（换台、停止时调用）。 */
        clear() {
          this.items.length = 0
          this.ticker.length = 0
          this.received = 0
          this.dropped = 0
          this.popularity = 0
          // 换台必须把「看过人数」一起清掉，否则新房间会短暂显示上一个房间的数
          this.watched = ''
          this.emit({ watched: '' })
          if (this.ctx && this.canvas) {
            const { width, height } = this.canvas.getBoundingClientRect()
            this.ctx.clearRect(0, 0, width, height)
          }
        },
      }
      let resizeObserver = null

      /** 收一条弹幕事件；不排队，满了就丢。 */
      function pushDanmaku(event) {
        if (!danmaku.enabled) return
        const ctx = danmaku.ctx
        if (!ctx) return

        if (event.kind === 'watched') {
          // 实测：op=3 心跳回复里那个人气值在部分房间恒为 1（B 站自己标了"已废弃"），
          // 显示"人气 1"比不显示更糟。WATCHED_CHANGE 才是真数据。
          danmaku.watched = event.text || (event.num ? event.num + '' : '')
          danmaku.emit({ watched: danmaku.watched })
          return
        }
        if (event.kind === 'fans') return
        if (event.kind === 'superchat-delete') {
          danmaku.ticker = danmaku.ticker.filter((row) => !event.ids.includes(row.id))
          return
        }

        const entry = tickerEntry(event)
        if (entry) {
          danmaku.ticker.push({ ...entry, bornAt: performance.now() })
          if (danmaku.ticker.length > DANMAKU.TICKER_MAX) danmaku.ticker.shift()
          ensureLoop()
          return
        }

        if (event.kind !== 'danmaku') return

        danmaku.received += 1
        if (danmaku.items.length >= DANMAKU.MAX) {
          // 有意 backpressure：宁可丢新弹幕，也不积压过时弹幕
          danmaku.dropped += 1
          return
        }

        const text = String(event.text || '').trim()
        if (text === '') return

        ctx.font = fontSpec(danmaku.fontSize)
        const width = ctx.measureText(text).width
        const span = danmaku.content.width
        // §5.6：长弹幕天然更快，保证所有弹幕的过屏时间一致
        const speed = (span + width) / 8
        const now = performance.now()
        const lanes = laneCount()
        let lane = -1
        for (let i = 0; i < lanes; i += 1) {
          if (laneAvailable(danmaku.items, i, width, speed, span, now)) { lane = i; break }
        }
        if (lane < 0) {
          danmaku.dropped += 1
          return
        }
        danmaku.items.push({
          text,
          width,
          speed,
          lane,
          bornAt: now,
          color: danmakuColor(event.color, event.guardLevel),
          guardLevel: event.guardLevel || 0,
          medal: event.medalName || '',
          size: danmaku.fontSize,
        })
        ensureLoop()
      }

      function laneCount() {
        const laneHeight = danmaku.fontSize * 1.55
        if (laneHeight <= 0) return 0
        return Math.max(1, Math.floor((danmaku.content.height * DANMAKU.AREA) / laneHeight))
      }

      /**
       * 让 canvas 贴合**视频内容区**，而不是整个 stage。
       *
       * `<video>` 是 `objectFit: contain`，窄面板 + 16:9 必然留黑边。
       * 弹幕飘在黑边上会显得"跑到画面外"，所以按视频真实比例算内接矩形。
       */
      function syncCanvasBox() {
        const canvas = danmaku.canvas
        const stage = danmaku.stage
        if (!canvas || !stage) return
        const rect = stage.getBoundingClientRect()
        const width = Math.max(1, Math.round(rect.width))
        const height = Math.max(1, Math.round(rect.height))
        const dpr = window.devicePixelRatio || 1
        if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
          canvas.width = Math.round(width * dpr)
          canvas.height = Math.round(height * dpr)
        }
        canvas.style.width = width + 'px'
        canvas.style.height = height + 'px'
        const ctx = canvas.getContext('2d')
        if (!ctx) return
        danmaku.ctx = ctx
        // 每次重设尺寸后 transform 会被重置，必须重新设
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

        // 内接矩形：跟着这一路视频的真实比例走
        const video = danmaku.video
        const vw = (video && video.videoWidth) || 16
        const vh = (video && video.videoHeight) || 9
        const scale = Math.min(width / vw, height / vh)
        const contentWidth = vw * scale
        const contentHeight = vh * scale
        danmaku.content = {
          x: (width - contentWidth) / 2,
          y: (height - contentHeight) / 2,
          width: contentWidth,
          height: contentHeight,
        }
        // 字号跟着画面宽度自适应：窄栏里 16px、宽一点的浮窗里 22px
        danmaku.fontSize = Math.round(Math.min(22, Math.max(13, contentWidth / 22)))
      }

      /**
       * 弹幕挂载点。
       *
       * **不要把 canvas 直接塞进 React 管理的 stage**：stage 的子节点由 React
       * 协调（缓冲提示、错误遮罩都会进出），手工 appendChild 进去的元素在
       * React 增删兄弟节点时位置不可预期，极端情况下会被一起摘掉。
       * 正确做法是让 React 渲染一个空容器（它只认这一个子节点），
       * 我们只往容器**内部**塞 canvas —— 容器内部不归 React 管。
       */
      function attachDanmaku(layer, video) {
        if (!layer) return
        detachDanmaku()
        const canvas = document.createElement('canvas')
        canvas.setAttribute('aria-hidden', 'true')
        canvas.style.position = 'absolute'
        canvas.style.inset = '0'
        canvas.style.width = '100%'
        canvas.style.height = '100%'
        canvas.style.pointerEvents = 'none'   // ★ 不吃指针事件，原生控制条才点得到
        canvas.style.zIndex = '1'
        canvas.style.opacity = String(DANMAKU.OPACITY)
        canvas.style.display = danmaku.enabled ? 'block' : 'none'
        layer.appendChild(canvas)
        danmaku.canvas = canvas
        danmaku.stage = layer
        danmaku.video = video || null
        danmaku.ctx = canvas.getContext('2d')
        syncCanvasBox()

        if (typeof window.ResizeObserver === 'function') {
          resizeObserver = new window.ResizeObserver(() => syncCanvasBox())
          // ★ 修复：这里原本写的是 observe(stage)，但 attachDanmaku 的作用域里
          // 没有 stage 变量（它只是 syncCanvasBox 里的局部名）。useEffect 一执行
          // 就抛 ReferenceError，被宿主 SlotErrorBoundary 捕获后整块渲染成空白 div
          // —— 就是"入口在、面板一片空白"的直接原因。要观察的是传入的 layer。
          resizeObserver.observe(layer)
        }
      }

      function detachDanmaku() {
        stopLoop()
        danmaku.clear()
        if (resizeObserver) {
          try { resizeObserver.disconnect() } catch { /* 忽略 */ }
          resizeObserver = null
        }
        if (danmaku.canvas && danmaku.canvas.parentNode) {
          danmaku.canvas.parentNode.removeChild(danmaku.canvas)
        }
        danmaku.canvas = null
        danmaku.ctx = null
        danmaku.stage = null
      }

      function ensureLoop() {
        if (danmaku.raf !== null) return
        if (typeof window.requestAnimationFrame !== 'function') return
        danmaku.raf = window.requestAnimationFrame(frame)
      }

      function stopLoop() {
        if (danmaku.raf !== null && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(danmaku.raf)
        }
        danmaku.raf = null
      }

      /**
       * 渲染帧。
       *
       * `now` 是 rAF 给的**真实时间戳**（与 performance.now() 同一时基），
       * 每条弹幕的 x 由 `bornAt` 直接算出来，不做任何增量累加 ——
       * 丢帧、切后台、关垂直同步都不会让速度跑偏。
       */
      function frame(now) {
        danmaku.raf = null
        const ctx = danmaku.ctx
        const canvas = danmaku.canvas
        if (!ctx || !canvas) return
        const { width, height } = canvas.getBoundingClientRect()
        ctx.clearRect(0, 0, width, height)
        if (!danmaku.enabled) return

        const laneHeight = danmaku.fontSize * 1.55
        const top = danmaku.content.y + 4

        const alive = []
        for (const item of danmaku.items) {
          const age = (now - item.bornAt) / 1000
          const x = danmaku.content.width - item.speed * age
          // 右边缘也出画才算走完
          if (x + item.width < 0) continue
          alive.push(item)
          const y = top + item.lane * laneHeight + item.size
          ctx.font = fontSpec(item.size)
          ctx.textBaseline = 'alphabetic'
          // 描边保证在亮画面上也读得清
          ctx.lineWidth = Math.max(2, item.size / 7)
          ctx.strokeStyle = 'rgba(0,0,0,.72)'
          ctx.lineJoin = 'round'
          ctx.strokeText(item.text, x, y)
          ctx.fillStyle = item.color
          ctx.fillText(item.text, x, y)
        }
        danmaku.items = alive

        drawTicker(ctx, now, width, height)

        // 还有内容就继续画，画完就停下（不要把 rAF 空转成常驻的 CPU 饼）
        if (danmaku.items.length > 0 || danmaku.ticker.length > 0) ensureLoop()
      }

      /** 底部横幅：礼物 / 舰长 / SC 三种配色，逐条淡出。 */
      function drawTicker(ctx, now, width, height) {
        if (danmaku.ticker.length === 0) return
        const rows = []
        for (const row of danmaku.ticker) {
          const age = now - row.bornAt
          if (age > DANMAKU.TICKER_MS) continue
          rows.push({ ...row, alpha: Math.min(1, (DANMAKU.TICKER_MS - age) / 700) })
        }
        danmaku.ticker = danmaku.ticker.filter((row) => now - row.bornAt <= DANMAKU.TICKER_MS)
        const size = Math.max(11, Math.round(danmaku.fontSize * 0.78))
        const lineHeight = size + 10
        const bottom = danmaku.content.y + danmaku.content.height - 8
        ctx.font = '600 ' + size + 'px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
        ctx.textBaseline = 'middle'
        const tones = {
          gift: { bg: 'rgba(60,40,120,.78)', fg: '#ffd76e' },
          guard: { bg: 'rgba(120,60,20,.80)', fg: '#ffc98a' },
          superchat: { bg: 'rgba(10,90,150,.84)', fg: '#ffffff' },
        }
        rows.forEach((row, index) => {
          const tone = tones[row.tone] || tones.gift
          const y = bottom - (rows.length - 1 - index) * lineHeight
          const maxWidth = danmaku.content.width - 16
          let text = row.text
          while (text.length > 4 && ctx.measureText(text).width > maxWidth - 16) {
            text = text.slice(0, -2)
          }
          if (text !== row.text) text += '…'
          const textWidth = ctx.measureText(text).width
          ctx.globalAlpha = Math.max(0, row.alpha)
          ctx.fillStyle = tone.bg
          roundRect(ctx, danmaku.content.x + 8, y - lineHeight / 2 + 2, textWidth + 16, lineHeight - 4, 4)
          ctx.fill()
          ctx.fillStyle = tone.fg
          ctx.fillText(text, danmaku.content.x + 16, y + 1)
          ctx.globalAlpha = 1
        })
      }

      /**
       * 开关弹幕。
       *
       * 关掉的语义是**彻底关掉**：断开 SSE + 清空 + 停 rAF。
       * 只藏 canvas 而让连接继续跑，等于用户明说不要还在偷流量；
       * 而且 Host 侧的引用计数会一直认为"有人在看"，上游 WS 永远不断。
       *
       * 重新打开时用 `player.roomId`（这一路当前在播的房间），不是 `danmaku.roomId` ——
       * 后者已经被 disconnectDanmaku() 清空了。
       */
      function setDanmakuEnabled(value, player) {
        danmaku.enabled = Boolean(value)
        writeEnabledPref(danmaku.enabled)
        if (danmaku.canvas) danmaku.canvas.style.display = danmaku.enabled ? 'block' : 'none'
        if (!danmaku.enabled) {
          disconnectDanmaku()
          stopLoop()
          danmaku.clear()
        } else {
          if (player && player.roomId) connectDanmaku(player.roomId)
          ensureLoop()
        }
        // ★ 键名必须是 INITIAL_UI 里那个（danmakuEnabled）。
        //   写成 `enabled` 的话 UI state 里永远收不到这条更新 ——
        //   按钮之所以看着还对，是因为它直接读单例；这种"看起来对"最容易埋雷。
        danmaku.emit({ danmakuEnabled: danmaku.enabled })
      }

      /** 关掉弹幕流（换台、停止、隐藏、卸载时都要调）。 */
      function disconnectDanmaku() {
        if (danmaku.source) {
          try { danmaku.source.close() } catch { /* 忽略 */ }
          danmaku.source = null
        }
        danmaku.roomId = ''
        danmaku.status = 'idle'
        danmaku.detail = ''
        // 连接断了就不该继续画：残留的"已连接"状态会让人以为弹幕还活着
        danmaku.emit({ danmakuStatus: 'idle', danmakuDetail: '', watched: '' })
      }

      /**
       * 连上某个房间的弹幕流。
       *
       * 用 `EventSource`（SSE）而不是自建 WebSocket：宿主已经把 cookie 鉴权
       * 做在普通 HTTP 路由上了（§1.11），自建 WS 就得为 upgrade 再造一套。
       * 详细理由见 Host 半 `streamDanmaku()` 的注释。
       */
      function connectDanmaku(roomId) {
        if (!danmaku.enabled) return
        if (danmaku.roomId === roomId && danmaku.source) return
        if (typeof window.EventSource !== 'function') {
          danmaku.status = 'error'
          danmaku.detail = '当前运行时不支持 EventSource'
          danmaku.emit({ danmakuStatus: 'error', danmakuDetail: danmaku.detail })
          return
        }
        disconnectDanmaku()
        danmaku.roomId = roomId
        danmaku.status = 'connecting'
        danmaku.detail = ''
        danmaku.emit({ danmakuStatus: 'connecting', danmakuDetail: '' })

        const { prefix } = config()
        // EventSource 同源请求会自动带 cookie —— 不需要任何令牌参数
        const source = new window.EventSource(prefix + '/danmaku?roomId=' + encodeURIComponent(roomId))
        danmaku.source = source

        let everOpened = false
        source.onopen = () => {
          everOpened = true
        }
        source.addEventListener('status', (message) => {
          let payload = {}
          try { payload = JSON.parse(message.data) } catch { return }
          // ★ 只认 Host 转发的真实状态，不在前端自己猜（§6.1 类型一.3）
          danmaku.status = payload.state || 'connecting'
          danmaku.detail = payload.detail || ''
          danmaku.emit({ danmakuStatus: danmaku.status, danmakuDetail: danmaku.detail })
        })
        source.addEventListener('danmaku', (message) => {
          let payload = {}
          try { payload = JSON.parse(message.data) } catch { return }
          pushDanmaku(payload)
          if (danmaku.status !== 'connected') {
            danmaku.status = 'connected'
            danmaku.emit({ danmakuStatus: 'connected', danmakuDetail: '' })
          }
        })
        source.addEventListener('popularity', (message) => {
          let payload = {}
          try { payload = JSON.parse(message.data) } catch { return }
          danmaku.popularity = payload.popularity || 0
          // 不上界面：见 pushDanmaku 里 watched 那段注释
        })
        source.onerror = () => {
          // EventSource 自己会重连；这里只负责把状态说清楚。
          // 从来没 open 过 = 大概率是 401（没通过 DSH 登录校验），
          // 那种情况无限重连没有意义，必须让用户去刷新页面。
          if (!everOpened) {
            danmaku.status = 'unauthenticated'
            danmaku.detail = '弹幕流没有建立：页面可能没通过 DSH 登录校验，刷新页面再试'
            danmaku.emit({ danmakuStatus: danmaku.status, danmakuDetail: danmaku.detail })
            try { source.close() } catch { /* 忽略 */ }
            if (danmaku.source === source) danmaku.source = null
            return
          }
          danmaku.status = 'reconnecting'
          danmaku.detail = '弹幕连接断开，正在重连'
          danmaku.emit({ danmakuStatus: danmaku.status, danmakuDetail: danmaku.detail })
        }
      }

      return {
        danmaku, pushDanmaku, attachDanmaku, detachDanmaku,
        setDanmakuEnabled, connectDanmaku, disconnectDanmaku, stopLoop,
      }
    }


    // ─────────────── React 组件 ───────────────
    const INITIAL_UI = {
      status: 'idle', stream: null, room: null, error: null, note: null,
      retryable: false, hevcBlocked: false, effectiveCodec: 0,
      // undefined = 还没探测过
      hevcSupported: undefined,
      // 弹幕层的真实状态（Host 经 SSE 下发的，不是前端猜的）
      danmakuStatus: 'idle',
      danmakuDetail: '',
      danmakuEnabled: true,
      watched: '',
      // 每路独立音量（0~1）
      volume: 0.8,
    }

    /**
     * 方案文档 §1.5 早期写的 `props.navigation` 不存在。
     * 实测契约：导航信息在 slot 注入的 `useTabInfo()` 里 ——
     * `tabInfo.tab.navigation = { address, params, revision }`，另有 `tab.visible`。
     *
     * 这里永远只调用一个钩子（拿不到就用空实现），保持 hook 调用顺序稳定。
     */
    const noTabInfo = () => undefined

    function useTabInfoSafe(props) {
      const useTabInfo = (props && props.useTabInfo) || noTabInfo
      return useTabInfo()
    }

    /**
     * 从导航参数里拿房间号。
     *
     * M4：`openTab(KIND, { params: { roomId } })` 传进来的房间号，
     * 让"从别处一键打开某房间"成为可能（guide 卡片 / 以后 Agent 的工具都能用）。
     */
    function navigationRoomId(navigation) {
      const id = navigation && navigation.params && navigation.params.roomId
      return id ? String(id) : ''
    }

    function PlayerBody(props) {
      const videoRef = React.useRef(null)
      // ★ M4：每路一个 channel / 弹幕实例，用 useRef 持有（React 只持有，不渲染）。
      //   模块级单例会让第二路直接覆盖第一路。
      const channelRef = React.useRef(null)
      if (channelRef.current === null) {
        channelRef.current = { channel: createChannel(), dm: createDanmaku() }
      }
      const { channel, dm } = channelRef.current
      const { player } = channel
      const { danmaku } = dm

      const [ui, setUi] = React.useState(() => ({ ...INITIAL_UI, danmakuEnabled: danmaku.enabled }))
      const tabInfo = useTabInfoSafe(props)
      const navigation = tabInfo && tabInfo.tab && tabInfo.tab.navigation
      const visible = tabInfo && tabInfo.tab ? tabInfo.tab.visible !== false : true

      const initialRoom = navigationRoomId(navigation)
      const [roomInput, setRoomInput] = React.useState(String(initialRoom))
      const [inputError, setInputError] = React.useState('')
      const [qn, setQn] = React.useState(10000)
      // 弹幕 canvas 的容器（React 渲染的空 div，只作为挂载点，内容归 canvas 管）
      const layerRef = React.useRef(null)

      // ── M3：登录态 / 扫码对话框 / 弹幕输入 ──
      const [login, setLogin] = React.useState({ isLogin: false, uname: '', mid: '' })
      const [loginDialog, setLoginDialog] = React.useState(null)
        // null = 关闭；{png, qrcodeKey, status, error} = 打开
      const [dmInput, setDmInput] = React.useState('')
      const [dmSending, setDmSending] = React.useState(false)
      const [dmSendError, setDmSendError] = React.useState('')
      const pollTimer = React.useRef(null)

      React.useEffect(() => player.subscribe((patch) => setUi((prev) => ({ ...prev, ...patch }))), [])
      React.useEffect(() => danmaku.subscribe((patch) => setUi((prev) => ({ ...prev, ...patch }))), [])

      /** 挂载时查一次登录态（只读，失败就当未登录，不打扰用户）。 */
      React.useEffect(() => {
        let alive = true
        apiGet('/auth/status').then((r) => {
          if (alive && r && r.ok) setLogin({ isLogin: !!r.isLogin, uname: r.uname || '', mid: r.mid || '' })
        }).catch(() => {})
        return () => { alive = false }
      }, [])

      /**
       * 「编码」下拉框显示的是**实际生效的编码**，不是用户点过的那个。
       *
       * 这里刻意不再用一份独立的 `codec` state 去镜像它 ——
       * 之前那版是 `useEffect([ui.effectiveCodec])` 把值回写到本地 state，
       * 但 `effectiveCodec` 的初始值就是 0（AVC），
       * 用户选 HEVC → 探测失败想回写 0 → **依赖值没变，effect 不重跑** →
       * 下拉框一直显示 HEVC，而底部状态栏显示 avc。截图里那个自相矛盾就是它。
       *
       * 现在只有一个真相来源：`ui.effectiveCodec`（来自 player）。
       * 用户点了 HEVC 之后到 `play()` 回写之前，下拉框短暂显示 HEVC 是对的 ——
       * 那正是"正在尝试"的状态；一旦探测结论出来就会被纠正。
       */
      const codec = typeof ui.effectiveCodec === 'number' ? ui.effectiveCodec : 0

      /**
       * HEVC 选项是否可以选。
       * `ui.hevcSupported === false` 是"这台机器确实不支持"的结论，
       * 一旦得到，就不该再让人点一个注定的失败 —— 选项置灰并写明原因。
       */
      const hevcOff = ui.hevcBlocked || ui.hevcSupported === false

      // video 元素挂到这一路的 player 上；body 卸载时才销毁播放器
      React.useEffect(() => {
        const video = videoRef.current
        player.video = video
        // 状态由媒体元素驱动：真正的「出画面」只有 playing 事件能证明
        const onPlaying = () => { if (!player.suppressEvents) player.emit({ status: 'playing', error: null }) }
        const onWaiting = () => { if (!player.suppressEvents) player.emit({ status: 'buffering' }) }
        const onStalled = () => { if (!player.suppressEvents) player.emit({ status: 'buffering' }) }
        const onPause = () => { if (!player.suppressEvents) player.emit({ status: 'paused' }) }
        const onVolumeChange = () => {
          // 用户在原生控制条上拖了音量 → 记回这一路的 player，
          // 否则下次 play() 重新 attach 时会把旧值写回去，把用户的调整吞掉
          if (video && Math.abs(video.volume - player.volume) > 0.001) {
            player.volume = video.volume
            player.emit({ volume: video.volume })
          }
        }
        if (video) {
          video.addEventListener('playing', onPlaying)
          video.addEventListener('waiting', onWaiting)
          video.addEventListener('stalled', onStalled)
          video.addEventListener('pause', onPause)
          // 每路独立音量：挂上时就把这一路记着的音量写进去
          video.volume = player.volume
          video.addEventListener('volumechange', onVolumeChange)
        }
        return () => {
          if (video) {
            video.removeEventListener('playing', onPlaying)
            video.removeEventListener('waiting', onWaiting)
            video.removeEventListener('stalled', onStalled)
            video.removeEventListener('pause', onPause)
            video.removeEventListener('volumechange', onVolumeChange)
          }
          dm.disconnectDanmaku()
          dm.detachDanmaku()
          channel.stopPlayback()
          player.video = null
        }
      }, [])

      /**
       * 弹幕层挂在 stage 上。
       *
       * canvas 是 DOM 元素而不是 React 渲染出来的 —— 每帧重绘不该过 React，
       * 而且它必须**盖在 <video> 之上但完全不吃指针事件**（§6.1 类型一.1）。
       * 开关按钮是另一个元素，它是唯一可点的那一块。
       */
      React.useEffect(() => {
        dm.attachDanmaku(layerRef.current, videoRef.current)
        return () => dm.detachDanmaku()
      }, [])

      /**
       * 面板被折叠 / 隐藏 / 切走时暂停播放。
       * keepMounted 让 body 一直挂着，不主动暂停就会出现「看不见却在出声」。
       *
       * M4 多路下这一条就是"不可见路暂停"：同一 pane 里只有选中的 tab 才
       * `visible === true`（宿主契约："Docked bodies require expansion and selection"），
       * 所以开 4 路时只有正在看的那一路在解码，其余自动暂停省 CPU。
       * 浮窗里的路始终可见，不会被暂停。
       */
      React.useEffect(() => {
        const video = player.video
        if (!visible) {
          if (video) {
            try { video.pause() } catch { /* 忽略 */ }
          }
          // ★ 弹幕比视频更该停：它是一条永不结束的连接，
          //   还要持续跑 rAF 重绘。看不见就没理由烧 CPU 和流量。
          dm.disconnectDanmaku()
          dm.stopLoop()
          return
        }
        // 重新可见：如果还有在播的房间，把弹幕接回来
        if (player.roomId) dm.connectDanmaku(player.roomId)
      }, [visible, ui.status])

      // 再次导航到同一房间时也能重开（revision 每次导航 +1）。
      // openTab(KIND, { params: { roomId } }) 打开的 tab，首次渲染时 revision 已 ≥ 1
      // （宿主契约："Incremented on every navigation"），所以首次起播也走这里，
      // 不需要另一个只跑一次的 effect —— 两个 effect 会各发一次取流。
      const revision = (navigation && navigation.revision) || 0
      React.useEffect(() => {
        if (revision === 0) return
        const roomId = navigationRoomId(navigation)
        if (!roomId) return
        setRoomInput(String(roomId))
        setInputError('')
        dm.connectDanmaku(roomId)
        void channel.play(roomId, player.qn, player.codec)
        // 只在导航发生时触发
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [revision])

      async function onStart() {
        const roomId = roomInput.trim()
        // 输入校验只影响输入框本身，不动播放状态机 ——
        // 否则正在播的画面会被一个"房间号非法"的遮罩盖住
        if (!/^\d{1,12}$/.test(roomId)) {
          setInputError('房间号必须是数字')
          return
        }
        setInputError('')
        // 弹幕和视频是两条独立的通道：视频挂了弹幕还能看，反过来也一样
        danmaku.clear()
        dm.connectDanmaku(roomId)
        await channel.play(roomId, qn, codec)
      }

      /** 停止：视频与弹幕一起停，否则画面没了弹幕还在飘。 */
      function onStop() {
        dm.disconnectDanmaku()
        danmaku.clear()
        channel.stopPlayback()
      }

      function onQuality(value) {
        const next = Number(value)
        setQn(next)
        if (player.roomId) void channel.play(player.roomId, next, codec)
      }

      function onCodec(value) {
        const next = Number(value)
        if (next === 1 && hevcOff) {
          // 已知不可用（本机不支持 / 本会话失败），直接说明，不发起注定失败的取流
          setInputError('')
          player.addNote(ui.hevcBlocked
            ? '本路 HEVC 解码失败过，请换一台设备或重开面板再试'
            : '本机 MSE 不支持 HEVC，只能使用 AVC')
          return
        }
        if (next === codec) return
        if (player.roomId) {
          // 有在播的流：play() 会把实际生效的编码回写进 ui.effectiveCodec
          void channel.play(player.roomId, qn, next)
          return
        }
        // 还没起播：直接记到这一路的 player 上，下拉框立刻反映用户的选择
        player.codec = next
        player.emit({ effectiveCodec: next, note: null })
      }

      /**
       * 每路独立音量（M4）。
       * `<video>` 元素天然隔离，这里只是把滑块的值写进这一路的 video 和 player。
       * 原生控制条自带的音量也会改 video.volume，但不回写 player.volume ——
       * 下次 play() 重新 attach 时会把 player.volume 写回去。
       * 所以监听 video 的 volumechange 把用户在原生控制条上的调整也记下来。
       */
      function onVolume(value) {
        const next = Math.min(1, Math.max(0, Number(value)))
        player.volume = next
        if (player.video) player.video.volume = next
        player.emit({ volume: next })
      }

      // ── M3：登录操作 ──
      /** 关闭扫码对话框时清掉轮询定时器，别让它在后台一直跑。 */
      function stopPoll() {
        if (pollTimer.current !== null) {
          clearInterval(pollTimer.current)
          pollTimer.current = null
        }
      }

      async function onLogin() {
        stopPoll()
        setLoginDialog({ png: '', qrcodeKey: '', status: 'loading', error: '' })
        try {
          const r = await apiGet('/auth/qrcode')
          if (!r || !r.ok) {
            setLoginDialog({ png: '', qrcodeKey: '', status: 'error', error: (r && r.error) || '生成二维码失败' })
            return
          }
          setLoginDialog({ png: r.png, qrcodeKey: r.qrcodeKey, status: 'waiting', error: '' })
          // 每 1.5 秒轮询一次（B站二维码 180s 有效）；用 ref 防止卸载后回调
          pollTimer.current = setInterval(async () => {
            const p = await apiGet('/auth/poll', { key: r.qrcodeKey }).catch(() => null)
            if (!p || !p.ok) return
            if (p.status === 'success') {
              stopPoll()
              setLogin({ isLogin: !!p.isLogin, uname: p.uname || '', mid: p.mid || '' })
              setLoginDialog(null)
              // 登录态变了 → 重连弹幕（真实昵称），并重新取流（原画）
              dm.disconnectDanmaku()
              if (player.roomId) void channel.play(player.roomId, qn, codec)
            } else if (p.status === 'expired') {
              stopPoll()
              setLoginDialog((d) => d && { ...d, status: 'expired', error: '二维码已过期，请重新打开' })
            } else if (p.status === 'scanned') {
              setLoginDialog((d) => d && { ...d, status: 'scanned' })
            }
          }, 1500)
        } catch (e) {
          setLoginDialog({ png: '', qrcodeKey: '', status: 'error', error: String((e && e.message) || e) })
        }
      }

      async function onLogout() {
        stopPoll()
        await apiGet('/auth/logout').catch(() => {})
        setLogin({ isLogin: false, uname: '', mid: '' })
        dm.disconnectDanmaku()
        if (player.roomId) void channel.play(player.roomId, qn, codec)
      }

      // 卸载时清轮询
      React.useEffect(() => () => stopPoll(), [])

      /** 发弹幕：一条独立通道，发完不清空视频状态。 */
      async function onSendDanmaku() {
        const text = dmInput.trim()
        if (!text) return
        const roomId = player.roomId || roomInput.trim()
        if (!/^\d{1,12}$/.test(roomId)) {
          setDmSendError('请先输入数字房间号')
          return
        }
        setDmSending(true)
        setDmSendError('')
        try {
          const r = await apiGet('/danmaku/send', { roomId, msg: text })
          if (r && r.ok) {
            setDmInput('')
          } else {
            // 失败不清空草稿（§5.8）
            setDmSendError((r && r.error) || '发送失败')
          }
        } catch (e) {
          setDmSendError(String((e && e.message) || e))
        } finally {
          setDmSending(false)
        }
      }

      /** 重试必须用输入框里那个（已校验的）房间号，而不是可能过时的 player.roomId */
      function onRetry() {
        const roomId = player.roomId || roomInput.trim()
        if (!/^\d{1,12}$/.test(roomId)) {
          setInputError('房间号必须是数字')
          return
        }
        void channel.play(roomId, qn, codec)
      }

      const statusText = {
        idle: '未开始',
        resolving: '取流中…',
        loading: '加载中…',
        buffering: '缓冲中…',
        playing: '播放中',
        paused: '已暂停',
        reloading: '切换中…',
        offline: '未开播',
        unauthenticated: '未通过登录校验',
        error: '出错',
      }[ui.status] || ui.status

      const playing = ui.status === 'playing' || ui.status === 'buffering' || ui.status === 'paused'
      // 缓冲 / 暂停时不能盖黑屏：那会挡住画面和原生控制条
      const blocking = !playing
      const showChip = ui.status === 'buffering' || ui.status === 'reloading'

      return h('div', { style: S.root },
        h('div', { style: S.row },
          h('input', {
            style: inputError ? S.inputBad : S.input,
            value: roomInput,
            placeholder: '房间号，例如 6',
            'aria-label': 'B 站直播间房间号',
            'aria-invalid': inputError ? 'true' : undefined,
            onChange: (e) => { setRoomInput(e.target.value); if (inputError) setInputError('') },
            onKeyDown: (e) => { if (e.key === 'Enter') void onStart() },
          }),
          h('button', {
            style: S.btnPrimary, onClick: onStart,
            disabled: ui.status === 'resolving',
          }, ui.status === 'resolving' ? '取流中' : '播放'),
          h('button', {
            style: S.btn, onClick: onStop,
            disabled: ui.status === 'idle' && !player.roomId,
          }, '停止'),
        ),

        inputError && h('div', { style: S.err, role: 'alert' }, inputError),

        // M3 布局：画质 / 编码 / 登录 合并成紧凑一行（原来画质、编码各占一行，
        // 窄栏里贴边；加登录按钮前必须一起调）。用 flexWrap，窄栏自动折行。
        // M4：这一行里再加音量滑块 —— 多路同开时每路要能独立调音。
        h('div', { style: { ...S.row, gap: 4 } },
          h('select', {
            style: { ...S.select, flex: '1 1 auto', minWidth: 72 }, value: String(qn), 'aria-label': '画质',
            onChange: (e) => onQuality(e.target.value),
          }, QN_CHOICES.map(([value, label]) =>
            h('option', { key: value, value: String(value) }, label + ' ' + value))),

          h('select', {
            style: { ...S.select, flex: '1 1 auto', minWidth: 72 }, value: String(codec), 'aria-label': '编码',
            onChange: (e) => onCodec(e.target.value),
          },
            h('option', { value: '0' }, 'AVC'),
            h('option', { value: '1', disabled: hevcOff },
              hevcOff
                ? (ui.hevcBlocked ? 'HEVC(已失败)' : 'HEVC(不支持)')
                : 'HEVC'),
          ),

          // 每路独立音量（M4）
          h('label', {
            title: '这一路的音量',
            style: { display: 'inline-flex', alignItems: 'center', gap: 4, flex: '0 0 auto', color: 'var(--dsw-alias-label-secondary)', fontSize: 11 },
          },
            '音量',
            h('input', {
              type: 'range', min: 0, max: 1, step: 0.05,
              value: String(typeof ui.volume === 'number' ? ui.volume : player.volume),
              'aria-label': '这一路的音量',
              onChange: (e) => onVolume(e.target.value),
              style: { width: 64, height: 22 },
            }),
          ),

          login.isLogin
            ? h('button', {
                style: { ...S.btn, height: 28, flex: '0 0 auto', padding: '0 8px' },
                onClick: onLogout,
                title: '已登录：' + login.uname + '，点击退出',
              }, login.uname ? login.uname.slice(0, 6) : '已登录')
            : h('button', {
                style: { ...S.btnPrimary, height: 28, flex: '0 0 auto', padding: '0 8px' },
                onClick: onLogin,
                title: '扫码登录后可看原画、发弹幕',
              }, '登录'),
        ),

        // 标题：让人确认自己看的是哪个房间
        ui.room && ui.room.title && h('div', { style: S.title, title: ui.room.title },
          (ui.room.live ? '● ' : '○ ') + ui.room.title),

        h('div', { style: S.stage },
          h('video', {
            ref: videoRef,
            style: S.video,
            controls: true,
            playsInline: true,
            'aria-label': '直播间画面',
          }),
          showChip && h('div', { style: S.chip }, statusText),
          // 弹幕层容器：position:absolute; inset:0；canvas 由 attachDanmaku 塞进来。
          // 放在 video 之后 → 天然盖在画面上；pointerEvents:none → 吃不到控制条。
          h('div', {
            ref: layerRef,
            style: {
              position: 'absolute', inset: 0, zIndex: 1,
              pointerEvents: 'none', overflow: 'hidden',
            },
            'aria-hidden': 'true',
          }),
          // 读 ui.danmakuEnabled（React state），不直接读单例 ——
          // 见 danmakuToggle 里那段注释
          danmakuToggle(ui, () => dm.setDanmakuEnabled(!ui.danmakuEnabled, player)),
          blocking && h('div', { style: S.overlay },
            h('div', { style: S.overlayCard },
              h('div', null, statusText),
              // 这行字压在视频黑底 + 半透明黑罩之上，属于画面内容而不是面板 chrome：
              // 用主题 error token 在亮色主题下会是深红，压在黑底上读不清。
              ui.error && h('div', { style: { marginTop: 6, color: '#ffb4b4' } }, String(ui.error)),
              ui.status === 'error' && ui.retryable && h('button', {
                style: { ...S.btn, marginTop: 8 },
                onClick: onRetry,
              }, '重新取流'),
              // 令牌过期时重试没用：页面里那份令牌就是旧的，只能刷新
              ui.status === 'unauthenticated' && h('button', {
                style: { ...S.btn, marginTop: 8 },
                onClick: () => { window.location.reload() },
              }, '刷新页面'),
            )),
        ),

        // ── M3：弹幕输入栏（登录后才可发；未登录给出明确提示）──
        h('div', { style: { ...S.row, gap: 4 } },
          h('input', {
            style: { ...S.input, flex: '1 1 auto', minWidth: 80 },
            value: dmInput,
            placeholder: login.isLogin ? '说点什么…（回车发送）' : '登录后可发弹幕',
            'aria-label': '弹幕内容',
            disabled: !login.isLogin || dmSending,
            maxLength: 100,
            onChange: (e) => { setDmInput(e.target.value); if (dmSendError) setDmSendError('') },
            onKeyDown: (e) => { if (e.key === 'Enter') void onSendDanmaku() },
          }),
          h('button', {
            style: { ...S.btnPrimary, flex: '0 0 auto', padding: '0 10px' },
            onClick: onSendDanmaku,
            disabled: !login.isLogin || dmSending || !dmInput.trim(),
          }, dmSending ? '发送中' : '发送'),
        ),
        dmSendError && h('div', { style: S.err, role: 'alert' }, dmSendError),

        ui.status === 'idle' && !ui.room && h('div', { style: S.empty },
          '输入 B 站直播间房间号（例如 6），然后点「播放」。',
          h('br'),
          '未登录时最高只能取到 250（超清），原画需要登录。',
          h('br'),
          '点上方「+ 新开一路」可以再开一个房间同时监控。'),

        h('div', { style: S.row, role: 'status', 'aria-live': 'polite' },
          h('span', { style: S.meta }, statusText),
          ui.stream && h('span', { style: S.meta },
            ' · ' + ui.stream.codec.toUpperCase() +
            ' · ' + ui.stream.format +
            ' · ' + ui.stream.qnLabel + '(' + ui.stream.qn + ')' +
            ' · ' + ui.stream.channel +
            (ui.stream.media ? ' · ' + ui.stream.media.width + '×' + ui.stream.media.height : '')),
        ),

        // 弹幕状态单独一行：它和视频是两条通道，混在一行会互相淹没
        h('div', { style: S.row, 'aria-live': 'polite' },
          h('span', { style: S.meta }, '弹幕'),
          h('span', { style: danmakuStatusStyle(ui.danmakuStatus) }, danmakuStatusText(ui.danmakuStatus)),
          ui.watched && h('span', { style: S.meta }, ' · ' + ui.watched),
          ui.danmakuDetail && h('span', { style: S.meta }, ' · ' + ui.danmakuDetail),
        ),

        ui.note && h('div', { style: S.warn }, ui.note),

        // ── M3：扫码登录对话框（覆盖整个面板，点遮罩或关闭按钮退出）──
        loginDialog && h('div', {
          style: {
            position: 'absolute', inset: 0, zIndex: 10,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'rgba(0,0,0,.6)', padding: 12,
          },
          onClick: () => { stopPoll(); setLoginDialog(null) },
        },
          h('div', {
            style: {
              maxWidth: 280, width: '100%', padding: 16, borderRadius: 8,
              background: 'var(--dsw-alias-bg-layer-2)',
              border: '1px solid var(--dsw-alias-border-l2)',
              color: 'var(--dsw-alias-label-primary)',
              textAlign: 'center', pointerEvents: 'auto',
            },
            onClick: (e) => { if (e && e.stopPropagation) e.stopPropagation() },
          },
            h('div', { style: { ...S.title, marginBottom: 10, fontSize: 13 } }, '扫码登录 B 站'),
            loginDialog.status === 'loading'
              ? h('div', { style: S.meta }, '正在生成二维码…')
              : h('img', {
                  src: loginDialog.png, alt: '登录二维码',
                  style: { width: 200, height: 200, imageRendering: 'pixelated' },
                }),
            h('div', { style: { ...S.meta, marginTop: 8 } },
              loginDialog.status === 'waiting' ? '请用 B 站 App 扫码'
                : loginDialog.status === 'scanned' ? '已扫描，请在手机上确认'
                : loginDialog.status === 'expired' ? '二维码已过期'
                : loginDialog.status === 'error' ? '生成失败' : ''),
            loginDialog.error && h('div', { style: { ...S.err, marginTop: 6 } }, loginDialog.error),
            h('button', {
              style: { ...S.btn, marginTop: 12 },
              onClick: () => { stopPoll(); setLoginDialog(null) },
            }, '关闭'),
          ),
        ),
      )
    }


    /** 弹幕状态文案（只有这一处映射，别在按钮上再写一套）。 */
    function danmakuStatusText(state) {
      return {
        idle: '未开始',
        connecting: '连接中…',
        handshaking: '握手中…',
        connected: '已连接',
        reconnecting: '重连中…',
        offline: '房间未开播',
        error: '出错',
        unauthenticated: '未通过登录校验',
      }[state] || String(state || '未知')
    }

    function danmakuStatusStyle(state) {
      if (state === 'connected') return { ...S.meta, color: 'var(--dsw-alias-state-success-primary)' }
      if (state === 'error' || state === 'unauthenticated') {
        return { ...S.meta, color: 'var(--dsw-alias-state-error-primary)' }
      }
      if (state === 'offline' || state === 'reconnecting') {
        return { ...S.meta, color: 'var(--dsw-alias-state-warn-primary)' }
      }
      return S.meta
    }

    /**
     * 弹幕开关。
     *
     * 四条硬要求：
     *   1. 它是**覆盖层里唯一可点**的东西（canvas 是 pointerEvents:none），
     *      所以必须自己把 pointerEvents 打开；
     *   2. 位置放右上角，避开 `<video controls>` 的播放键与时间条（它们在底部）；
     *   3. 关掉之后必须还能看见它 —— 否则用户关一次就再也开不回来
     *      （和 §1.4.1 的 guide 是同一个教训）；
     *   4. **读 `ui.danmakuEnabled` 而不是 `danmaku.enabled`。**
     *      直接读单例看着"更直接"，但 React 不会因为单例变化而重渲染 ——
     *      它之所以恰好能更新，只是因为这次 setDanmakuEnabled 顺手触发了
     *      setUi。一旦哪天 emit 的键名对不上（这就真发生过一次），
     *      按钮就会停在旧值上。**state 驱动渲染，单例只负责存**。
     */
    function danmakuToggle(ui, onToggle) {
      const on = Boolean(ui.danmakuEnabled)
      return h('button', {
        style: {
          position: 'absolute', top: 8, right: 8, zIndex: 3,
          height: 22, padding: '0 8px', borderRadius: 999, cursor: 'pointer',
          border: '1px solid rgba(255,255,255,.35)',
          background: on ? 'rgba(0,0,0,.62)' : 'rgba(0,0,0,.42)',
          color: on ? '#fff' : 'rgba(255,255,255,.7)',
          font: '11px/1 system-ui, -apple-system, sans-serif',
          pointerEvents: 'auto',
        },
        onClick: onToggle,
        'aria-pressed': on ? 'true' : 'false',
        'aria-label': on ? '关闭弹幕' : '打开弹幕',
        title: on ? '关闭弹幕' : '打开弹幕',
      }, on ? '弹幕 开' : '弹幕 关')
    }

    /**
     * 标题条。
     *
     * M4 多路：同一个 pane 里可能同时开着几个「B站直播」tab，光看 tab 名分不出
     * 哪路是哪个房间。这里读导航参数里的 roomId 附在标题后面
     * （标题 slot 和 body 一样拿得到 useTabInfo，§1.5）。
     * 拿不到 useTabInfo 时退回纯标题，不 crash。
     */
    function TitleChip(props) {
      let label = 'B站直播'
      try {
        const info = useTabInfoSafe(props)
        const roomId = navigationRoomId(info && info.tab && info.tab.navigation)
        if (roomId) label += ' · ' + roomId
      } catch { /* 标题只是装饰，别因为拿不到信息而把 tab 弄坏 */ }
      return h('span', { title: label }, label)
    }

    /**
     * 本地错误边界：body 里任何渲染 / useEffect 抛错，都在这里兜住，
     * 显示一段可读的错误，而不是让错误冒泡到宿主的 SlotErrorBoundary。
     *
     * 宿主对 keyed entry 的崩溃处理是 **abdicate**（scoped-slots.tsx 的
     * onEntryError + ridger 的 reportEntryError），会把整格换成没有内容的
     * deadCell —— 用户看到的就是"面板一片空白，什么都没有"，连报错都没有。
     * 有了这层边界，即便将来某个 hook（比如 useTabInfo）在极端时序下抛错，
     * 用户也能看到明确提示，而不是对着空白发懵。
     */
    class PlayerBodyBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error) {
        return { error }
      }
      componentDidCatch(error) {
        console.error('[dsh-bili-live] 面板渲染失败：', error)
      }
      render() {
        if (this.state.error) {
          return h('div', { style: { ...S.root, gap: 10 } },
            h('div', { style: { ...S.err, fontSize: 13 } },
              '面板渲染出错：' + String(this.state.error && this.state.error.message || this.state.error)),
            h('div', { style: S.meta }, '请把这条信息反馈给插件开发者；可尝试刷新页面或关闭后从 guide 重新打开。'),
            h('button', {
              style: S.btn,
              onClick: () => { try { window.location.reload() } catch { /* 忽略 */ } },
            }, '刷新页面'),
          )
        }
        return this.props.children
      }
    }
    function SafePlayerBody(props) {
      return h(PlayerBodyBoundary, null, h(PlayerBody, props))
    }

    /**
     * 自动打开的策略：**用户没主动关过就打开。**
     *
     * 早期版本用的是「开过一次就不再开」，结果是用户一旦关掉 tab，
     * 之后无论怎么刷新都再也回不来 —— 面板彻底消失。这里的标记只在
     * 用户**主动关闭**时置位（靠 sidebarRight.registerCloseHandler），
     * 靠 guide 卡片或自动打开重新出现时清除。
     */
    const CLOSED_KEY = 'dsh-bili-live.closed-by-user'

    function store() {
      try {
        return window.localStorage
      } catch {
        return null
      }
    }

    function closedByUser() {
      const s = store()
      return s !== null && s.getItem(CLOSED_KEY) === '1'
    }

    function markClosed() {
      const s = store()
      if (s !== null) s.setItem(CLOSED_KEY, '1')
    }

    function markReopened() {
      const s = store()
      if (s !== null) s.removeItem(CLOSED_KEY)
    }

    /**
     * 当前会话里是否已经有本插件的 tab（含浮窗、其它 pane）。
     *
     * ★ 重启后「入口在、面板空白」的根因（2026-12-01 第二次排查）：
     * 宿主的 `right.openTabs` 来自 SidebarTabInventory，它构造时就把
     * **localStorage 里所有会话**的旧布局读进快照（源码注释原话：
     * "Read saved layouts once before the root service is published"、
     * "open tab metadata across saved and adopted Sessions"）。
     * 之前只按 `row.kind === KIND` 判断 —— 重启后上次运行遗留的旧会话记录
     * 还在表里，于是误判"已经开着"，自动打开被跳过，而当前会话其实没有
     * tab，右侧栏就是一片空白。
     *
     * 现在只认**当前挂载会话**（`right.mounted`）的记录：
     *   - mounted 还没就绪（undefined）→ 旧布局更不能算数，视为没开过；
     *   - 有 mounted → 只匹配该 sessionId 的行。
     */
    /**
     * 当前会话里本插件开着几路。
     *
     * 只认**当前挂载会话**（`right.mounted`）的记录：
     *   - mounted 还没就绪（undefined）→ 旧布局更不能算数，视为 0 路；
     *   - 有 mounted → 只数该 sessionId 的行。
     *
     * M4 多路：这里返回数量而不是布尔，"是否自动打开"与"关掉时是否剩别的路"
     * 两个判断都从它来 —— 同一个事实只有一个真相来源。
     */
    function countOpenTabs(right) {
      const source = right && right.openTabs
      if (!source || typeof source.getSnapshot !== 'function') return 0
      const mounted = right.mounted && typeof right.mounted.getSnapshot === 'function'
        ? right.mounted.getSnapshot() : undefined
      // 没有当前会话时，openTabs 里全可能是旧布局残留，绝不能据此抑制自动打开
      if (mounted === undefined) return 0
      return source.getSnapshot().filter((row) => row.kind === KIND && row.sessionId === mounted).length
    }

    /**
     * 当前会话里是否已经有本插件的 tab（含浮窗、其它 pane、多路）。
     *
     * ★ 重启后「入口在、面板空白」的根因（2026-12-01 第二次排查）：
     * 宿主的 `right.openTabs` 来自 SidebarTabInventory，它构造时就把
     * **localStorage 里所有会话**的旧布局读进快照（源码注释原话：
     * "Read saved layouts once before the root service is published"、
     * "open tab metadata across saved and adopted Sessions"）。
     * 之前只按 `row.kind === KIND` 判断 —— 重启后上次运行遗留的旧会话记录
     * 还在表里，于是误判"已经开着"，自动打开被跳过，而当前会话其实没有
     * tab，右侧栏就是一片空白。
     *
     * M4 语义（用户 2026-12-02 定）：**至少有一路就算开着**，不再追加空面板。
     */
    function hasOpenTab(right) {
      return countOpenTabs(right) > 0
    }

    /** apply() 把 sidebarRight 存进来给 NewChannelButton 用（它拿不到 ctx）。 */
    const serviceCache = { right: null }

    return {
      // ★ 冷启动回归（重启 DSH 后右侧栏入口消失）：
      // ctx.get() 只能同步读到"此刻已经 provide 的服务"。reload 顺序不保证
      // ui-sidebar-right 先于本包激活：首次安装时它已经在前，ctx.get 侥幸成功；
      // 重启时本包可能先跑，ctx.get 返回 undefined，于是 tab/guide 全不注册，
      // 而 Cordis 的 service 通知只发给 inject 里声明了该服务的 fiber
      // （reflect.ts 的 notify()：if (!(name in fiber.inject)) continue），
      // 本包就永远不会再被唤醒。把三个服务都声明成硬依赖，fiber 会等待它们
      // 就绪后才激活，且顺序变化时由 Cordis 自动 reload。
      inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
      /**
       * 只暴露给自检脚本用的纯函数与工厂。
       *
       * 宿主的 loader 不读这个字段，多一个键没有副作用；
       * 而弹幕轨道算法（laneAvailable）是这一段里唯一"算错了画面就乱"
       * 的部分 —— 它必须在离线自检里能被驱动，而不是靠人眼看弹幕有没有重叠。
       *
       * M4：`danmaku` 单例没了，换成 `createDanmaku()` —— 自检用两个实例
       * 互相推弹幕来钉"多路隔离"。
       */
      __test__: {
        laneAvailable, danmakuColor, tickerEntry, DANMAKU, readEnabledPref, writeEnabledPref,
        createDanmaku, createChannel, navigationRoomId, hasOpenTab,
      },
      apply(ctx) {
        // NewChannelButton 拿不到 ctx，把控制器存给它；fiber 卸载时清掉
        serviceCache.right = ctx.get('sidebarRight') || null
        ctx.effect(() => () => { serviceCache.right = null })

        // ── 1. 注册 tab 类型 ──
        //
        // guide 条目是关键：没有它，用户关掉 tab 之后在 UI 里**没有任何入口**
        // 能把它叫回来（guide 页只列出注册了 guide 的类型）。
        // 宿主的 browser / files / terminal / plan 都注册了。
        //
        // ★ M4：`multiple: true` —— 宿主 tab-registry.ts 的定义原文：
        //   "Each open by kind creates independent content; omission keeps one
        //    page per kind in each pane."
        // 不加它，同一 pane 里第二次 openTab(KIND) 会被去重成"聚焦已有 tab"，
        // 第二路永远开不出来。加了之后每次 openTab 的 contentId 都是
        // `sidebar://bili-live/<uuid>`，各路是真正独立的 tab。
        const tabs = ctx.get('sidebarRightTabs')
        if (tabs) {
          ctx.effect(() => tabs.register({
            id: TAB_ID,
            kind: KIND,
            priority: 'extension',
            multiple: true,
            keepMounted: true,
            title: () => 'B站直播',
            guide: [{
              id: 'open',
              order: 40,
              title: () => 'B站直播',
              description: () => '打开 B 站直播间面板（可同时开多路）',
            }],
          }))
        } else {
          console.warn('[dsh-bili-live] sidebarRightTabs 不可达，跳过 tab 注册')
        }

        // ── 2. body 与标题（key 必须等于 definition.id）──
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, SafePlayerBody)))

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: TAB_ID }, TitleChip)))

        // ── 3. 记住"用户主动关掉了"，避免之后每次加载又抢回来 ──
        //
        // M4 多路下的语义：用户关掉**最后一路**时才算"用户主动关了"。
        // 关掉其中一路、还剩别的路，不置位 —— 否则下次刷新剩余那路会被抑制。
        ctx.effect(() => {
          const right = ctx.get('sidebarRight')
          if (!right || typeof right.registerCloseHandler !== 'function') return () => {}
          // 宿主对同一 kind 只接受一个处理器，重复注册会直接抛错。
          // Cordis 因 inject 依赖变化而 reload 时，旧 fiber 的 effect 可能
          // 尚未完全清理；用 try/catch 兜住，别让一个已经存在的处理器把
          // 整个插件 fiber 拖进 FAILED（那会连带 slot 注册一起消失）。
          try {
            return right.registerCloseHandler(KIND, () => {
              // close handler 在 tab 被移除**之前**调用，此刻快照里还包含它自己；
              // 只剩它自己（≤1）= 关掉后一路不剩 → 才算用户主动关了整个面板。
              const remaining = countOpenTabs(right)
              if (remaining <= 1) markClosed()
            })
          } catch (e) {
            console.warn('[dsh-bili-live] registerCloseHandler 已存在，跳过：' + (e && e.message))
            return () => {}
          }
        })

        // ── 4. 需要时自动停靠打开（等 seats 就绪）──
        //
        // 多路语义（用户 2026-12-02 定）：**当前会话至少有一路就不开新的**。
        // 一路都没有、且用户没主动关过，才自动开第一路。这样刷新 / 重启后
        // 布局恢复出来的几路不会被再追加一个空面板。
        ctx.effect(() => {
          const timer = setTimeout(() => {
            const right = ctx.get('sidebarRight')
            if (!right) return
            if (hasOpenTab(right)) return
            // 用户主动关过的话，尊重它 —— 但 guide 卡片随时能叫回来
            if (closedByUser()) return
            try {
              right.openTab(KIND)
              markReopened()
            } catch (e) {
              console.warn('[dsh-bili-live] openTab 失败：' + (e && e.message))
            }
          }, 500)
          return () => clearTimeout(timer)
        })

        // ── 5. M4：「+ 新开一路」入口 ──
        //
        // 放在 shell.overlay（frame-wide 悬浮层）：一个固定在右下角的小按钮，
        // 点一下就 openTab(KIND) 开一个新的空白路（multiple:true 保证不去重）。
        // 不做成 dialog / 不塞进每个 tab 的工具栏 —— 塞进 tab 里会每路一个，
        // 用户在 4 个面板里看到 4 个"+"，而它们干的是同一件事。
        //
        // ★ shell.overlay 是 **list** slot：注册用 `id`（与其它 15 个宿主/插件
        //   entry 一致），不是 keyed slot 的 `key`。slot 契约原文："The layer
        //   itself is click-through — entries opt back into pointer events"，
        //   按钮自己是 <button>，天然 opt back in。
        ctx.effect(() => ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'dsh-bili-live.new-channel', order: 90 }, NewChannelButton)))
      },
    }

    /**
     * 当前会话里本插件开着几路 —— **响应式**版本，给 React 组件用。
     *
     * `right.openTabs` 是宿主的 ObservableSnapshot（getSnapshot + subscribe），
     * 正好是 useSyncExternalStore 要的形状。用计数字符串而不是数字，
     * 因为 getSnapshot 每次必须返回同一个引用（数字相等但 [] 不相等）。
     */
    function useOpenChannelCount() {
      const right = serviceCache.right
      const source = right && right.openTabs
      const mounted = right && right.mounted
      const subscribe = (cb) => {
        if (!source || typeof source.subscribe !== 'function') return () => {}
        const un1 = source.subscribe(cb)
        const un2 = mounted && typeof mounted.subscribe === 'function' ? mounted.subscribe(cb) : () => {}
        return () => { if (typeof un1 === 'function') un1(); un2() }
      }
      const getSnapshot = () => String(countOpenTabs(right))
      return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }

    /**
     * 「+ 新开一路」按钮。
     *
     * 它自己绝对定位在右下角，不参与 overlay 的布局（宿主 overlay 是 frame-wide
     * 的 list slot，各 entry 自管位置）。
     *
     * 只在当前会话**已有至少一路**时显示，且随开/关实时变化（useSyncExternalStore
     * 订阅宿主的 openTabs）：一路都没有时自动打开 / guide 卡片已经能开第一路，
     * 再放个"+"反而让人困惑，而且那个固定位置的按钮会一直压在聊天区右下角。
     */
    function NewChannelButton() {
      const count = useOpenChannelCount()
      const right = serviceCache.right
      if (!right || count === '0') return null
      const openNew = () => {
        try {
          right.openTab(KIND)
          markReopened()
        } catch (e) {
          console.warn('[dsh-bili-live] 新开一路失败：' + (e && e.message))
        }
      }
      return h('button', {
        style: {
          position: 'fixed', right: 16, bottom: 16, zIndex: 50,
          height: 30, padding: '0 12px', borderRadius: 999, cursor: 'pointer',
          border: '1px solid var(--dsw-alias-brand-primary)',
          background: 'var(--dsw-alias-bg-layer-2)',
          color: 'var(--dsw-alias-brand-primary)',
          font: '12px/1 system-ui, -apple-system, sans-serif',
          boxShadow: '0 2px 8px rgba(0,0,0,.25)',
        },
        onClick: openNew,
        title: '再开一个直播间，同时监控（可拖成浮窗或分栏）',
        'aria-label': '新开一路直播间',
      }, '+ 新开一路')
    }
  },
})
