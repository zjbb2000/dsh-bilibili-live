/**
 * dsh-bili-live · Client half — M1
 *
 * M1 目标：出画面。
 *   - 房间号 → Host 取流 → <video> 播放（AVC + fMP4 + hls.js 是跨平台基线）
 *   - 运行时探测 HEVC；探测不到静默走 AVC
 *   - HEVC 解码失败 → 单向降级 AVC 并记住，不再重试
 *   - 三层看门狗（时间轴 / 画面 / 冻结恢复）
 *
 * 通信：fetch('/bili-live-api/...')，令牌来自 window.__DSH_BILI_LIVE__（Host 经 index injection 下发）。
 * hls.js 从 Host 自建路由加载 —— dsh-client-modules 的 ./assets/* 只服务图片扩展名，.js 必然 404。
 */

window.__ModuleLoader__.load({
  id: 'dsh-bili-live',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TAB_ID = 'dsh-bili-live'
    const KIND = 'bili-live'

    /** 页面级配置：Host 注入的一次性令牌。 */
    const config = () => {
      const g = window.__DSH_BILI_LIVE__
      return { token: (g && g.token) || '', prefix: (g && g.prefix) || '/bili-live-api' }
    }

    /** 带令牌的 API 调用。 */
    async function apiGet(path, params) {
      const { token, prefix } = config()
      const qs = new URLSearchParams(params || {})
      qs.set('t', token)
      const res = await fetch(prefix + path + '?' + qs.toString(), { headers: { accept: 'application/json' } })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        let parsed = null
        try { parsed = JSON.parse(text) } catch { /* 非 JSON 响应 */ }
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
        overflow: 'hidden',
      },
      row: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' },
      input: {
        flex: 1, minWidth: 64, padding: '4px 8px', borderRadius: 4,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      btn: {
        padding: '4px 10px', borderRadius: 4, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      btnPrimary: {
        padding: '4px 10px', borderRadius: 4, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-brand-primary)',
        background: 'var(--dsw-alias-brand-primary)',
        color: '#fff', font: 'inherit',
      },
      select: {
        padding: '4px 6px', borderRadius: 4,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      stage: {
        position: 'relative', flex: 1, minHeight: 150, borderRadius: 6, overflow: 'hidden',
        background: '#000', border: '1px solid var(--dsw-alias-border-l1)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      },
      video: { width: '100%', height: '100%', objectFit: 'contain', display: 'block', background: '#000' },
      overlay: {
        position: 'absolute', inset: 0, display: 'flex', alignItems: 'center',
        justifyContent: 'center', textAlign: 'center', padding: 12,
        color: '#fff', background: 'rgba(0,0,0,.55)',
      },
      meta: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 },
      warn: { color: 'var(--dsw-alias-state-warn-primary)', fontSize: 11, lineHeight: 1.5 },
      err: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 },
      log: {
        maxHeight: 84, overflow: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, monospace',
        fontSize: 10, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)',
        borderTop: '1px solid var(--dsw-alias-border-l1)', paddingTop: 4,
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
      qn: 10000,
      codec: 0,           // 0=AVC 1=HEVC
      hevcBlocked: false, // 单向降级：一旦 HEVC 解码失败，本会话不再试
      gen: 0,             // 解析器代次：迟到的取流结果直接丢弃
      watchdog: null,
      subscribers: new Set(),

      emit(patch) {
        for (const fn of this.subscribers) fn(patch)
      },
      subscribe(fn) {
        this.subscribers.add(fn)
        return () => this.subscribers.delete(fn)
      },
      reset() {
        for (const fn of this.subscribers) fn({ status: 'idle', stream: null, error: null, note: null, retryable: false })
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
      const { token, prefix } = config()
      player.hlsLoading = new Promise((resolve, reject) => {
        const script = document.createElement('script')
        script.src = prefix + '/asset/hls.min.js?t=' + encodeURIComponent(token)
        script.async = true
        script.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('hls.js 已加载但无 Hls 全局')))
        script.onerror = () => reject(new Error('hls.js 脚本加载失败（路由或令牌问题）'))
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

    /** 取流 + 起播。 */
    async function play(roomId, qn, codec) {
      const video = player.video
      if (!video) return
      player.gen += 1
      const gen = player.gen
      player.roomId = roomId

      player.emit({ status: 'resolving', error: null, note: null, retryable: false })

      let wantCodec = codec
      if (wantCodec === 1) {
        if (player.hevcBlocked) {
          wantCodec = 0
          player.emit({ note: '本会话 HEVC 解码失败过，已固定 AVC' })
        } else if (!(await probeHevc())) {
          wantCodec = 0
          player.emit({ note: '本机 MSE 不支持 HEVC，已自动使用 AVC' })
        }
      }
      if (gen !== player.gen) return

      let data
      try {
        data = await apiGet('/play-url', { roomId, qn: String(qn), codec: String(wantCodec) })
      } catch (e) {
        if (gen === player.gen) player.emit({ status: 'error', error: '取流请求失败：' + (e && e.message), retryable: true })
        return
      }
      if (gen !== player.gen) return // 迟到的结果直接丢弃
      if (!data.ok) {
        player.emit({ status: 'error', error: data.error || '取流失败', retryable: true })
        return
      }

      const stream = data.stream
      player.qn = qn
      player.codec = wantCodec

      const note = [
        stream.notes && stream.notes.length ? stream.notes.join(' / ') : '',
        // ★ 实际画质只认 current_qn：accept_qn 会谎报
        stream.qn < qn ? `画质受限：请求 ${qn}，实际 ${stream.qn}（${stream.qnLabel}）` : '',
      ].filter(Boolean).join(' · ')

      player.emit({ status: 'loading', stream, note: note || null })

      if (stream.format === 'flv') {
        player.emit({ status: 'error', error: 'FLV 需要 mpegts.js，M1 只接了 HLS', retryable: false })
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
              player.emit({ status: 'reloading', note: 'HEVC 解码失败，已降级 AVC 并记住' })
              void play(roomId, qn, 0)
              return
            }
            if (!detail || !detail.fatal) return
            // 地址过期 / 网络中断 → 反应式重取，不做定时预刷新
            player.emit({ status: 'error', error: '播放中断：' + (details || 'unknown'), retryable: true })
          })
          hls.loadSource(stream.url)
          hls.attachMedia(video)
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (gen !== player.gen) return
            video.play().catch(() => { /* 自动播放被拦，等用户点播放 */ })
          })
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          // Safari / WebKit：原生 HLS
          video.src = stream.url
          video.play().catch(() => { /* 忽略 */ })
        } else {
          player.emit({ status: 'error', error: '当前浏览器既不支持 hls.js 也不支持原生 HLS' })
          return
        }

        if (player.video) player.video.volume = 0.8
        // 状态由 <video> 自己的事件推进：attachMedia 之后还没出画面，不能先报 playing
        player.emit({ status: 'loading' })
        startWatchdog((e) => player.emit({ status: 'error', error: e.message, retryable: true }))
      } catch (e) {
        if (gen === player.gen) player.emit({ status: 'error', error: '起播失败：' + (e && e.message), retryable: true })
      }
    }

    function stopPlayback() {
      player.gen += 1
      stopWatchdog()
      destroyHls()
      player.roomId = ''
      player.reset()
    }

    /**
     * 方案文档 §1.5 写的 `props.navigation` 是错的。
     * 实测契约：body 拿到的标准 props 里没有 navigation，导航信息在 slot 注入的
     * `useTabInfo()` 钩子里 —— `tabInfo.tab.navigation = { address, params, revision }`。
     * 这里保留一个空实现的兜底，保证钩子调用顺序稳定（props 里没有 useTabInfo 时也不会崩）。
     */
    function fallbackTabInfo() {
      return undefined
    }

    // ─────────────── React 组件 ───────────────
    function PlayerBody(props) {
      const videoRef = React.useRef(null)
      const [ui, setUi] = React.useState({
        status: 'idle', stream: null, error: null, note: null, retryable: false,
      })
      const useTabInfo = (props && props.useTabInfo) || fallbackTabInfo
      const tabInfo = useTabInfo()
      const navigation = tabInfo && tabInfo.tab && tabInfo.tab.navigation
      const initialRoom = (navigation && navigation.params && navigation.params.roomId) || '6'
      const [roomInput, setRoomInput] = React.useState(String(initialRoom))
      const [qn, setQn] = React.useState(10000)
      const [codec, setCodec] = React.useState(0)
      const [log, setLog] = React.useState([])

      const push = React.useCallback((message) => {
        setLog((lines) => [...lines.slice(-20), message])
      }, [])

      React.useEffect(() => player.subscribe((patch) => setUi((prev) => ({ ...prev, ...patch }))), [])

      // video 元素挂到单例上；body 卸载时才销毁播放器
      React.useEffect(() => {
        const video = videoRef.current
        player.video = video
        // 状态由媒体元素驱动：真正的「出画面」只有 playing 事件能证明
        const onPlaying = () => player.emit({ status: 'playing', error: null })
        const onWaiting = () => player.emit({ status: 'buffering' })
        const onStalled = () => player.emit({ status: 'buffering' })
        if (video) {
          video.addEventListener('playing', onPlaying)
          video.addEventListener('waiting', onWaiting)
          video.addEventListener('stalled', onStalled)
        }
        return () => {
          if (video) {
            video.removeEventListener('playing', onPlaying)
            video.removeEventListener('waiting', onWaiting)
            video.removeEventListener('stalled', onStalled)
          }
          stopPlayback()
          player.video = null
        }
      }, [])

      // 再次导航到同一房间时也能重开（revision 每次导航 +1）
      const revision = (navigation && navigation.revision) || 0
      React.useEffect(() => {
        if (revision === 0) return
        const roomId = navigation && navigation.params && navigation.params.roomId
        if (!roomId) return
        setRoomInput(String(roomId))
        void play(String(roomId), player.qn, player.codec)
        // 只在导航发生时触发
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [revision])

      async function onStart() {
        const roomId = roomInput.trim()
        if (!/^\d{1,12}$/.test(roomId)) {
          setUi((prev) => ({ ...prev, status: 'error', error: '房间号必须是数字' }))
          return
        }
        push('起播 room=' + roomId + ' qn=' + qn + ' codec=' + codec)
        await play(roomId, qn, codec)
      }

      function onQuality(value) {
        const next = Number(value)
        setQn(next)
        if (player.roomId) void play(player.roomId, next, codec)
      }

      function onCodec(value) {
        const next = Number(value)
        setCodec(next)
        if (player.roomId) void play(player.roomId, qn, next)
      }

      const statusText = {
        idle: '未开始',
        resolving: '取流中…',
        loading: '加载中…',
        buffering: '缓冲中…',
        playing: '播放中',
        reloading: '切换中…',
        error: '出错',
      }[ui.status] || ui.status

      return h('div', { style: S.root },
        h('div', { style: S.row },
          h('input', {
            style: S.input,
            value: roomInput,
            placeholder: '房间号',
            'aria-label': 'B 站直播间房间号',
            onChange: (e) => setRoomInput(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') void onStart() },
          }),
          h('button', { style: S.btnPrimary, onClick: onStart, disabled: ui.status === 'resolving' }, '播放'),
          h('button', { style: S.btn, onClick: stopPlayback, disabled: ui.status === 'idle' }, '停止'),
        ),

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
            h('option', { value: '1' }, 'HEVC（探测后可用）')),
        ),

        h('div', { style: S.stage },
          h('video', {
            ref: videoRef,
            style: S.video,
            controls: true,
            playsInline: true,
          }),
          ui.status !== 'playing' && h('div', { style: S.overlay },
            h('div', null,
              h('div', null, statusText),
              ui.error && h('div', { style: { marginTop: 6, color: '#ffb4b4' } }, String(ui.error)),
              ui.status === 'error' && ui.retryable && h('button', {
                style: { ...S.btn, marginTop: 8 },
                onClick: () => { void play(player.roomId || roomInput.trim(), qn, codec) },
              }, '重新取流'),
            )),
        ),

        h('div', { style: S.row },
          h('span', { style: S.meta }, statusText),
          ui.stream && h('span', { style: S.meta },
            ' · ' + ui.stream.codec.toUpperCase() +
            ' · ' + ui.stream.format +
            ' · ' + ui.stream.qnLabel + '(' + ui.stream.qn + ')' +
            ' · ' + ui.stream.channel +
            (ui.stream.media ? ' · ' + ui.stream.media.width + '×' + ui.stream.media.height : '')),
        ),

        ui.note && h('div', { style: S.warn }, ui.note),

        h('div', { style: S.log }, log.map((line, index) => h('div', { key: index }, line))),
      )
    }

    function TitleChip() {
      return h('span', null, 'B站直播')
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // ── 1. 注册 tab 类型 ──
        const tabs = ctx.get('sidebarRightTabs')
        if (tabs) {
          ctx.effect(() => tabs.register({
            id: TAB_ID,
            kind: KIND,
            priority: 'extension',
            keepMounted: true,
            title: () => 'B站直播',
          }))
        } else {
          console.warn('[dsh-bili-live] sidebarRightTabs 不可达，跳过 tab 注册')
        }

        // ── 2. body 与标题（key 必须等于 definition.id）──
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, PlayerBody)))

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: TAB_ID }, TitleChip)))

        // ── 3. 默认停靠打开（等 seats 就绪）──
        ctx.effect(() => {
          const timer = setTimeout(() => {
            const right = ctx.get('sidebarRight')
            if (!right) return
            try {
              right.openTab(KIND)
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
