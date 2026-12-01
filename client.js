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

    // ── 样式：只用宿主主题 token，跟随明暗切换 ──
    const S = {
      root: {
        display: 'flex', flexDirection: 'column', gap: 8,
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

    // ─────────────── 播放器单例（存在 React 之外） ───────────────
    /**
     * keepMounted 只能保住「隐藏 / 切会话」；用户关 tab 仍会卸载。
     * hls 实例与 video 元素放在这里，才能保证「切画质不重建播放器」。
     */
    const player = {
      video: null,
      hls: null,
      hlsLoading: null,
      roomId: '',
      room: null,          // /room 的结果（标题、开播状态）
      stream: null,        // 当前已取到的流信息
      qn: 10000,
      codec: 0,            // 0=AVC 1=HEVC
      hevcBlocked: false,  // 单向降级：一旦 HEVC 解码失败，本会话不再试
      /**
       * HEVC 能力探测结果，按会话缓存。
       * 探测要真的 `addSourceBuffer` 一次（`isTypeSupported` 会谎报），
       * 最长可等 2.4 秒 —— 每次切台都测一遍是不可接受的延迟。
       * `undefined` = 还没测过。
       */
      hevcSupported: undefined,
      gen: 0,              // 解析器代次：迟到的取流结果直接丢弃
      /** 取流期间压住 <video> 的事件，避免旧流把状态翻回 playing */
      suppressEvents: false,
      watchdog: null,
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

    /** 加载 hls.js（一次）。 */
    function loadHlsLib() {
      if (window.Hls) return Promise.resolve(window.Hls)
      if (player.hlsLoading) return player.hlsLoading
      const { prefix } = config()
      player.hlsLoading = new Promise((resolve, reject) => {
        const script = document.createElement('script')
        // 不带令牌：鉴权靠 DSH 的会话 cookie，浏览器自动带上
        script.src = prefix + '/asset/hls.min.js'
        script.async = true
        script.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('hls.js 已加载但无 Hls 全局')))
        script.onerror = () => reject(new Error('hls.js 脚本加载失败（路由问题或未通过登录校验）'))
        document.head.appendChild(script)
      }).catch((e) => {
        player.hlsLoading = null
        throw e
      })
      return player.hlsLoading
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
          player.addNote('本会话 HEVC 解码失败过，已固定使用 AVC')
        } else {
          // 探测结果按会话缓存：真的 addSourceBuffer 一次最长要等 2.4 秒
          if (player.hevcSupported === undefined) player.hevcSupported = await probeHevc()
          if (!player.hevcSupported) {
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
        hevcSupported: player.hevcSupported,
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
              player.addNote('HEVC 解码失败，已降级 AVC 并记住（本会话不再尝试）')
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

        if (player.video) player.video.volume = 0.8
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

    // ─────────────── React 组件 ───────────────
    const INITIAL_UI = {
      status: 'idle', stream: null, room: null, error: null, note: null,
      retryable: false, hevcBlocked: false, effectiveCodec: 0,
      // undefined = 还没探测过
      hevcSupported: undefined,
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

    function PlayerBody(props) {
      const videoRef = React.useRef(null)
      const [ui, setUi] = React.useState(INITIAL_UI)
      const tabInfo = useTabInfoSafe(props)
      const navigation = tabInfo && tabInfo.tab && tabInfo.tab.navigation
      const visible = tabInfo && tabInfo.tab ? tabInfo.tab.visible !== false : true

      const initialRoom = (navigation && navigation.params && navigation.params.roomId) || ''
      const [roomInput, setRoomInput] = React.useState(String(initialRoom))
      const [inputError, setInputError] = React.useState('')
      const [qn, setQn] = React.useState(10000)

      React.useEffect(() => player.subscribe((patch) => setUi((prev) => ({ ...prev, ...patch }))), [])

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

      // video 元素挂到单例上；body 卸载时才销毁播放器
      React.useEffect(() => {
        const video = videoRef.current
        player.video = video
        // 状态由媒体元素驱动：真正的「出画面」只有 playing 事件能证明
        const onPlaying = () => { if (!player.suppressEvents) player.emit({ status: 'playing', error: null }) }
        const onWaiting = () => { if (!player.suppressEvents) player.emit({ status: 'buffering' }) }
        const onStalled = () => { if (!player.suppressEvents) player.emit({ status: 'buffering' }) }
        const onPause = () => { if (!player.suppressEvents) player.emit({ status: 'paused' }) }
        if (video) {
          video.addEventListener('playing', onPlaying)
          video.addEventListener('waiting', onWaiting)
          video.addEventListener('stalled', onStalled)
          video.addEventListener('pause', onPause)
        }
        return () => {
          if (video) {
            video.removeEventListener('playing', onPlaying)
            video.removeEventListener('waiting', onWaiting)
            video.removeEventListener('stalled', onStalled)
            video.removeEventListener('pause', onPause)
          }
          stopPlayback()
          player.video = null
        }
      }, [])

      /**
       * 面板被折叠 / 隐藏 / 切走时暂停播放。
       * keepMounted 让 body 一直挂着，不主动暂停就会出现「看不见却在出声」。
       */
      React.useEffect(() => {
        const video = player.video
        if (!video) return
        if (!visible) {
          try { video.pause() } catch { /* 忽略 */ }
        }
      }, [visible])

      // 再次导航到同一房间时也能重开（revision 每次导航 +1）
      const revision = (navigation && navigation.revision) || 0
      React.useEffect(() => {
        if (revision === 0) return
        const roomId = navigation && navigation.params && navigation.params.roomId
        if (!roomId) return
        setRoomInput(String(roomId))
        setInputError('')
        void play(String(roomId), player.qn, player.codec)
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
        await play(roomId, qn, codec)
      }

      function onQuality(value) {
        const next = Number(value)
        setQn(next)
        if (player.roomId) void play(player.roomId, next, codec)
      }

      function onCodec(value) {
        const next = Number(value)
        if (next === 1 && hevcOff) {
          // 已知不可用（本机不支持 / 本会话失败），直接说明，不发起注定失败的取流
          setInputError('')
          player.addNote(ui.hevcBlocked
            ? '本会话 HEVC 解码失败过，请换一台设备或重开面板再试'
            : '本机 MSE 不支持 HEVC，只能使用 AVC')
          return
        }
        if (next === codec) return
        if (player.roomId) {
          // 有在播的流：play() 会把实际生效的编码回写进 ui.effectiveCodec
          void play(player.roomId, qn, next)
          return
        }
        // 还没起播：直接记到单例上，下拉框立刻反映用户的选择
        player.codec = next
        player.emit({ effectiveCodec: next, note: null })
      }

      /** 重试必须用输入框里那个（已校验的）房间号，而不是可能过时的 player.roomId */
      function onRetry() {
        const roomId = player.roomId || roomInput.trim()
        if (!/^\d{1,12}$/.test(roomId)) {
          setInputError('房间号必须是数字')
          return
        }
        void play(roomId, qn, codec)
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
            style: S.btn, onClick: stopPlayback,
            disabled: ui.status === 'idle' && !player.roomId,
          }, '停止'),
        ),

        inputError && h('div', { style: S.err, role: 'alert' }, inputError),

        h('div', { style: S.row },
          h('span', { style: S.meta }, '画质'),
          h('select', {
            style: S.select, value: String(qn), 'aria-label': '画质',
            onChange: (e) => onQuality(e.target.value),
          }, QN_CHOICES.map(([value, label]) =>
            h('option', { key: value, value: String(value) }, label + ' ' + value))),

          h('span', { style: S.meta }, '编码'),
          h('select', {
            style: S.select, value: String(codec), 'aria-label': '编码',
            onChange: (e) => onCodec(e.target.value),
          },
            h('option', { value: '0' }, 'AVC（全平台）'),
            h('option', { value: '1', disabled: hevcOff },
              // 探测结论出来后就不再写"探测后可用"了 —— 那会让人以为选了就能用
              hevcOff
                ? (ui.hevcBlocked ? 'HEVC（本会话已失败）' : 'HEVC（本机不支持）')
                : 'HEVC（探测后可用）')),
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

        ui.status === 'idle' && !ui.room && h('div', { style: S.empty },
          '输入 B 站直播间房间号（例如 6），然后点「播放」。',
          h('br'),
          '未登录时最高只能取到 250（超清），原画需要登录。'),

        h('div', { style: S.row, role: 'status', 'aria-live': 'polite' },
          h('span', { style: S.meta }, statusText),
          ui.stream && h('span', { style: S.meta },
            ' · ' + ui.stream.codec.toUpperCase() +
            ' · ' + ui.stream.format +
            ' · ' + ui.stream.qnLabel + '(' + ui.stream.qn + ')' +
            ' · ' + ui.stream.channel +
            (ui.stream.media ? ' · ' + ui.stream.media.width + '×' + ui.stream.media.height : '')),
        ),

        ui.note && h('div', { style: S.warn }, ui.note),
      )
    }

    function TitleChip() {
      return h('span', null, 'B站直播')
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

    /** 该会话里是否已经有本插件的 tab（含浮窗、其它 pane）。 */
    function hasOpenTab(right) {
      const source = right && right.openTabs
      if (!source || typeof source.getSnapshot !== 'function') return false
      return source.getSnapshot().some((row) => row.kind === KIND)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // ── 1. 注册 tab 类型 ──
        //
        // guide 条目是关键：没有它，用户关掉 tab 之后在 UI 里**没有任何入口**
        // 能把它叫回来（guide 页只列出注册了 guide 的类型）。
        // 宿主的 browser / files / terminal / plan 都注册了。
        const tabs = ctx.get('sidebarRightTabs')
        if (tabs) {
          ctx.effect(() => tabs.register({
            id: TAB_ID,
            kind: KIND,
            priority: 'extension',
            keepMounted: true,
            title: () => 'B站直播',
            guide: [{
              id: 'open',
              order: 40,
              title: () => 'B站直播',
              description: () => '打开 B 站直播间面板',
            }],
          }))
        } else {
          console.warn('[dsh-bili-live] sidebarRightTabs 不可达，跳过 tab 注册')
        }

        // ── 2. body 与标题（key 必须等于 definition.id）──
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, PlayerBody)))

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: TAB_ID }, TitleChip)))

        // ── 3. 记住"用户主动关掉了"，避免之后每次加载又抢回来 ──
        ctx.effect(() => {
          const right = ctx.get('sidebarRight')
          if (!right || typeof right.registerCloseHandler !== 'function') return () => {}
          return right.registerCloseHandler(KIND, () => { markClosed() })
        })

        // ── 4. 需要时自动停靠打开（等 seats 就绪）──
        ctx.effect(() => {
          const timer = setTimeout(() => {
            const right = ctx.get('sidebarRight')
            if (!right) return
            // 已经开着（布局恢复出来的）就别再开一次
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
      },
    }
  },
})
