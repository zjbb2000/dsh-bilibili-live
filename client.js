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
  // ★ 必须等于 package.json 的 name，否则 client 半静默不加载（plan §1.2）。
  //   localStorage 的键（dsh-bili-live.*）与日志前缀保持不变：改它们会让
  //   已装用户的弹幕开关 / 宫格布局偏好静默丢失，而它们不参与任何身份解析。
  id: 'dsh-bilibili-live',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TAB_ID = 'dsh-bilibili-live'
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
      // M5：/following/status 需要重复参数 mid=1&mid=2，URLSearchParams 的对象形式
      // 会把数组拼成逗号串（后端 getAll 读不到），这里手工展开一次。
      const qs = new URLSearchParams()
      for (const [key, value] of Object.entries(params || {})) {
        if (Array.isArray(value)) {
          for (const item of value) qs.append(key, String(item))
        } else {
          qs.set(key, String(value))
        }
      }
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
        display: 'flex', flexDirection: 'column', gap: 6,
        position: 'relative', // M3：登录对话框用它做绝对定位锚点
        padding: 8, height: '100%', boxSizing: 'border-box',
        font: '12px/1.5 system-ui, -apple-system, sans-serif',
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-bg-layer-1)',
        // ★ 必须 hidden 而不是 auto：flex 列只有在容器高度**确定**时才会把剩余
        //   空间分给 flex:1 的子项。overflowY:'auto' 让容器可以"长高"，子项就
        //   只会长到 minHeight，单路画面看起来像被压扁了一截（用户 2026-12-02）。
        //   浮窗拉小时每格自己 overflow:hidden 裁掉溢出，错误文案压在画面里，不会被裁没。
        overflow: 'hidden',
      },
      row: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' },
      // 工具栏：不折行（折行会吃掉画面高度），窄到放不下就横向滚
      toolbar: { display: 'flex', gap: 6, alignItems: 'center', flex: '0 0 auto', flexWrap: 'nowrap', overflowX: 'auto', overflowY: 'hidden' },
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
      // ── M5.1：顶部栏入口（会话标题栏右侧 utilities）──
      headerEntry: { display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 },
      headerEntryBtn: {
        height: 24, boxSizing: 'border-box',
        padding: '0 8px', borderRadius: 6, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-secondary)',
        font: '11px/1 system-ui, -apple-system, sans-serif',
        whiteSpace: 'nowrap',
      },
      headerAvatar: {
        position: 'relative', width: 24, height: 24, padding: 0,
        border: 'none', borderRadius: '50%', cursor: 'pointer',
        background: 'transparent', display: 'block', flexShrink: 0,
      },
      headerDot: {
        position: 'absolute', right: -1, bottom: -1, width: 8, height: 8,
        borderRadius: '50%', display: 'block',
        background: 'var(--dsw-alias-state-error-primary)',
        border: '1px solid var(--dsw-alias-bg-layer-1)',
        boxSizing: 'border-box', pointerEvents: 'none',
      },
      headerMore: {
        fontSize: 10, color: 'var(--dsw-alias-label-secondary)',
        whiteSpace: 'nowrap', flexShrink: 0,
      },
      /**
       * M13：首页（hero 阶段）入口的右上角落点。
       *
       * 会话页的入口挂在 `conversation.session.header.utilities` 里，但那条
       * 只在 sessionId 存在且非 hideChrome 时才渲染 —— 首页根本不挂载它。
       * 所以首页改由 `conversation.hero.frame` 的 HOC 层补同一个组件。
       *
       * hero frame 包在 `.body`（position:relative）里，而 `.body` 紧跟在
       * 40px 高的空 header 之后。为了让入口与会话页标题栏同一行，
       * 用 absolute + `top:-30` 回到 header 的 10px 内边距处。用 absolute
       * 而非 fixed，才能在右侧栏打开时仍贴着**会话栏**的右边缘，而不是
       * 跑到窗口最右边。
       *
       * ★ 不能照抄 header 的 `right:28`：会话页的入口是 flex 项，天然排在
       *   `conversation.session.header.corner` 的「展开右侧栏」按钮左边；
       *   首页这个是 absolute 浮层，若也贴到 28px，就会盖住那颗按钮
       *   （按钮带 `margin-right:-16px`，实际占右边缘约 12~40px）。
       *   按宿主 CSS 算出「展开右侧栏」按钮的左边缘：
       *     header 右内边距 28 − corner 溢出 16 + 按钮宽 28 = 40px。
       *   首页入口右边缘必须停在这条线之外，所以用 `right:48`（留 8px 间隙）。
       *   会话页的入口是 flex 项，天然排在按钮左边（两者之间还有 8px gap）；
       *   首页是 absolute 浮层，必须自己让出这段空间，否则就会盖住按钮。
       *
       * macOS 下这行是窗口拖动区，必须显式 no-drag 才能点得到。
       */
      homeTopRight: {
        position: 'absolute', top: -30, right: 48, zIndex: 30,
        pointerEvents: 'auto', WebkitAppRegion: 'no-drag',
      },
      // 悬停浮层：用 fixed 定位钉在入口下方，避开宿主 header 的 overflow 裁剪
      // （overflow 只裁剪非 fixed 后代）。内容全部用主题 token，不写死颜色。
      hoverPopover: {
        position: 'fixed', zIndex: 40, width: 300, maxHeight: '60vh',
        overflowY: 'auto', padding: 10, borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l2)',
        boxShadow: '0 8px 28px rgba(0,0,0,.32)',
        color: 'var(--dsw-alias-label-primary)',
        font: '12px/1.5 system-ui, -apple-system, sans-serif',
      },
      hoverGroupTitle: {
        fontSize: 11, color: 'var(--dsw-alias-label-secondary)',
        margin: '4px 2px 6px',
      },
      hoverItem: {
        display: 'flex', alignItems: 'center', gap: 8,
        width: '100%', boxSizing: 'border-box', textAlign: 'left',
        padding: '5px 6px', marginBottom: 4, borderRadius: 6, cursor: 'pointer',
        border: 'none', background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)', font: 'inherit',
      },
      hoverAvatar: { position: 'relative', width: 24, height: 24, flex: '0 0 auto' },
      hoverAvatarImg: { width: 24, height: 24, borderRadius: '50%', objectFit: 'cover', display: 'block' },
      hoverName: {
        flex: '1 1 auto', minWidth: 0,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      },
      hoverTitle: {
        flex: '0 1 120px', minWidth: 0, fontSize: 10,
        color: 'var(--dsw-alias-label-secondary)',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      },
      hoverDot: {
        width: 8, height: 8, borderRadius: '50%', flex: '0 0 auto',
        background: 'var(--dsw-alias-state-error-primary)',
      },
      hoverEmpty: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', padding: '4px 2px' },
      hoverFooter: {
        marginTop: 6, paddingTop: 6, fontSize: 10,
        borderTop: '1px solid var(--dsw-alias-border-l1)',
        color: 'var(--dsw-alias-label-secondary)',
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
      /**
       * 紧凑模式的「⋯」按钮：9 宫格时每格只有一两百像素，所有控件必须收起来，
       * 只在画面右上角留这一颗，点开才是操作面板（发弹幕 / 画质 / 播放停止关闭）。
       * 用户 2026-12-03 截图：9 路时发弹幕框、标题、状态把画面挡得看不清。
       */
      cellMenuBtn: {
        // ★ zIndex 必须**高于** cellPanel(5)：面板是 inset:3 盖住整格的，
        //   按钮在面板之下就再也点不到 —— 用户 2026-12-03 反馈"面板打开了收不回去"。
        position: 'absolute', top: 4, right: 4, zIndex: 6,
        width: 22, height: 22, padding: 0, borderRadius: 999, cursor: 'pointer',
        border: '1px solid rgba(255,255,255,.4)',
        background: 'rgba(0,0,0,.66)', color: '#fff',
        font: '13px/1 system-ui, -apple-system, sans-serif',
        pointerEvents: 'auto',
      },
      /** 面板打开时按钮变成「收起」态：更醒目，且始终浮在面板之上。 */
      cellMenuBtnOpen: {
        position: 'absolute', top: 4, right: 4, zIndex: 6,
        width: 22, height: 22, padding: 0, borderRadius: 999, cursor: 'pointer',
        border: '1px solid rgba(255,255,255,.75)',
        background: 'rgba(255,255,255,.92)', color: '#111',
        font: '700 13px/1 system-ui, -apple-system, sans-serif',
        pointerEvents: 'auto',
      },
      /** 紧凑模式的操作面板：盖住整格，半透明黑底，内容可滚。 */
      cellPanel: {
        position: 'absolute', inset: 3, zIndex: 5,
        background: 'rgba(14,14,14,.95)', borderRadius: 5,
        // 顶部多留 26px：右上角那颗「×」浮在面板之上（zIndex 6），别压住标题
        padding: '26px 6px 6px',
        display: 'flex', flexDirection: 'column', gap: 4,
        overflowY: 'auto', pointerEvents: 'auto',
        border: '1px solid rgba(255,255,255,.2)',
      },
      meta: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 },
      warn: { color: 'var(--dsw-alias-state-warn-primary)', fontSize: 11, lineHeight: 1.5 },
      err: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11, lineHeight: 1.5 },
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

    // ─────────────── M7：拖到对话页当背景（模块级，跨组件共享） ───────────────
    //
    // 需求来自一句很具体的话："把顶部正在直播的头像拖到对话页，就像壁纸那样播"。
    //
    // 技术上分两层，跟"页面里浮一个 div"完全不是一回事：
    //   1. **媒体层**：一个 `shell.overlay` 里的 React 组件，里面是 `<video>`；
    //      它被放在整帧之上、但通过 z-index 压到 UI 背后（见 WALLPAPER_CSS）。
    //   2. **让外壳让开**：光有背景没用 —— 宿主的侧栏、内容区、输入框都是不透明
    //      背景色，会把背景整块盖住。所以要通过 `theme.overrideTokens` 把几个
    //      bg 别名词换成半透明，外壳才"透"出来。
    //
    // 为什么要走 `overrideTokens` 而不是自己写 CSS 覆盖 `body[data-...]`：
    // 那是**宿主声明的服务**，层级会随主题正确叠加与撤除；而硬盖 body 属性
    // 依赖宿主的 DOM 细节，宿主改一次类名就全崩（wallpaper 那类做法就踩过
    // "选择器优先级输给宿主"的坑，只能靠 !important 硬顶）。
    const WALLPAPER_EVENT = 'dsh-bili-live:wallpaper'
    /** 拖拽时的 MIME：带自定义类型，避免和宿主自己的拖放（附件等）互相误吃。 */
    const WALLPAPER_MIME = 'application/x-dsh-bili-live-room'

    function requestWallpaper(payload) {
      try {
        window.dispatchEvent(new CustomEvent(WALLPAPER_EVENT, { detail: payload || null }))
      } catch (e) {
        console.warn('[dsh-bili-live] 派发壁纸事件失败：' + (e && e.message))
      }
    }

    /**
     * 壁纸层的样式。
     *
     * 关键点：`z-index` 必须是负值才能压到 UI 背后；`pointer-events:none`
     * 保证它不吃任何点击（否则整个界面都点不动了 —— 这是这类背景层最容易
     * 踩的坑）。`object-fit: cover` 铺满，配一层从中心透明的径向蒙版，
     * 让中间的对话文字仍然读得清（这是"壁纸"和"挡字"的分界）。
     */
    const WALLPAPER_CSS = `
/*
 * ★ 这一层必须挂在 document.body 上，不能挂在 shell.overlay 的容器里。
 *
 * 实测宿主布局（dsh-client-ui-layout 的 AppFrame.module.css）：
 *   .overlayLayer { z-index: 20; position: absolute; inset: 0 }
 *   .overlayLayer > * { pointer-events: auto }
 *
 * 两件事：
 *   1. z-index:20 + position:absolute 让 overlayLayer **建立了层叠上下文**，
 *      因此它内部一切再大的负 z-index 都逃不出这层 —— 视频会画在 20 层上，
 *      把整个界面盖住（而且点不动）。
 *   2. overlayLayer > * { pointer-events: auto } 会把我这一层的 pointer-events:none 顶掉。
 * 所以：**媒体层挂 body（z-index:-2，真正在 UI 背后）**，
 *       只有那颗退出徽标留在 overlayLayer 里（它本来就该浮在最上层）。
 */
.dshbw-layer {
  position: fixed; inset: 0; z-index: -2;
  overflow: hidden; pointer-events: none;
  opacity: 0; transition: opacity .45s ease;
  background: #05070b;
}
.dshbw-layer[data-on] { opacity: 1; }
.dshbw-layer > video {
  position: absolute; inset: 0;
  width: 100%; height: 100%;
  object-fit: cover; display: block;
  background: #05070b;
}
.dshbw-layer[data-fit="contain"] > video { object-fit: contain; }
/* 蒙版：中间透、四周压暗 —— 保证对话文字在亮画面上也读得清 */
.dshbw-scrim {
  position: fixed; inset: 0; z-index: -1; pointer-events: none;
  background:
    radial-gradient(ellipse at center, rgba(0,0,0,var(--dshbw-scrim-center,.18)) 0%,
                    rgba(0,0,0,var(--dshbw-scrim-edge,.62)) 100%);
}
/* 退出徽标：浮在 UI 之上（它在 overlayLayer 里，天然可点） */
.dshbw-badge {
  position: fixed; left: 50%; bottom: 12px; transform: translateX(-50%);
  display: flex; align-items: center; gap: 8px;
  /* 发弹幕框进来后一行放得下就一行，放不下自动折行，不会撑出屏幕 */
  flex-wrap: wrap; justify-content: center; max-width: calc(100vw - 24px);
  padding: 4px 10px; border-radius: 999px;
  background: rgba(0,0,0,.68); color: #fff;
  font: 11px/1.4 system-ui, -apple-system, sans-serif;
  backdrop-filter: blur(6px);
}
/* 发弹幕的输入框：发到当前背景这一间，与面板同一条 /danmaku/send */
.dshbw-dm-input {
  width: 150px; height: 20px; padding: 0 6px;
  background: rgba(255,255,255,.1); color: #fff;
  border: 1px solid rgba(255,255,255,.4); border-radius: 4px;
  font: 11px/1.4 system-ui, -apple-system, sans-serif;
  outline: none;
}
.dshbw-dm-input::placeholder { color: rgba(255,255,255,.55); }
.dshbw-dm-input:focus { border-color: rgba(255,255,255,.75); }
.dshbw-dm-err { color: #ffb4b4; max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

    /**
     * M12：浮动小窗的样式（与壁纸层的样式分开注入）。
     *
     * 为什么单独一份而不是并进 WALLPAPER_CSS：壁纸层与浮窗层是两个独立注册的
     * overlay 组件，谁先挂载不确定，各挂各的 <style> 卸载时各自摘掉最干净。
     */
    const FLOAT_CSS = `
/* ── M12：拖到对话页的浮动小窗（自由位置，浮在 UI 之上） ── */
.dshfw-win {
  position: fixed; z-index: 1;
  display: flex; flex-direction: column;
  border-radius: 8px; overflow: hidden;
  background: #05070b; color: #fff;
  box-shadow: 0 8px 28px rgba(0,0,0,.55);
  border: 1px solid rgba(255,255,255,.18);
  font: 11px/1.4 system-ui, -apple-system, sans-serif;
}
/* 小窗的拖动条：与面板里格子的那条同一套手感 */
.dshfw-bar {
  flex: 0 0 auto; height: 20px; cursor: grab;
  display: flex; align-items: center; gap: 6px;
  padding: 0 6px; background: rgba(255,255,255,.1);
  user-select: none;
}
.dshfw-bar:active { cursor: grabbing; }
.dshfw-name {
  flex: 1 1 auto; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dshfw-btn {
  flex: 0 0 auto; height: 16px; padding: 0 5px; font-size: 10px;
  background: rgba(255,255,255,.14); color: #fff; cursor: pointer;
  border: 1px solid transparent; border-radius: 3px;
}
.dshfw-btn:hover { background: rgba(255,255,255,.26); }
.dshfw-stage { position: relative; flex: 1 1 auto; min-height: 0; background: #05070b; }
.dshfw-stage > video { width: 100%; height: 100%; display: block; background: #05070b; object-fit: contain; }
/* 弹幕 canvas 由 attachDanmaku 塞进这个容器内部（不归 React 管） */
.dshfw-dm { position: absolute; inset: 0; pointer-events: none; }
.dshfw-foot {
  flex: 0 0 auto; display: flex; gap: 4px; align-items: center;
  padding: 3px 5px; background: rgba(0,0,0,.55);
}
.dshfw-input {
  flex: 1 1 auto; min-width: 0; height: 18px; padding: 0 5px; font-size: 10px;
  background: rgba(255,255,255,.1); color: #fff;
  border: 1px solid rgba(255,255,255,.35); border-radius: 3px; outline: none;
}
.dshfw-input::placeholder { color: rgba(255,255,255,.5); }
.dshfw-send {
  flex: 0 0 auto; height: 18px; padding: 0 6px; font-size: 10px;
  background: var(--dsw-alias-brand-primary); color: #fff; cursor: pointer;
  border: none; border-radius: 3px;
}
.dshfw-send:disabled { opacity: .5; cursor: default; }
.dshfw-err { padding: 0 5px 3px; color: #ffb4b4; font-size: 10px; }
.dshfw-stub { padding: 6px; color: rgba(255,255,255,.65); font-size: 10px; }
/* 拖动格子到对话页时的接收提示：告诉用户「松手会变成浮窗」 */
.dshfw-hint {
  position: fixed; left: 50%; top: 14px; transform: translateX(-50%);
  z-index: 2147483000; pointer-events: none;
  padding: 5px 12px; border-radius: 999px;
  background: rgba(0,0,0,.8); color: #fff; font: 11px/1.4 system-ui, -apple-system, sans-serif;
  border: 1px solid rgba(255,255,255,.3);
}
`
    /**
     * 背景正在播哪一间（房间号）。
     *
     * ★ 存在的理由：同一个房间"侧栏面板"和"背景"各有一条独立的流。
     *   两条都出声就是双声道回声 —— 这是拖背景之后最容易撞的体验问题。
     *   面板那一路据此把自己静音，把声音让给背景。
     */
    let wallpaperRoom = ''
    function backgroundRoomId() { return wallpaperRoom }

    /**
     * 面板里这一路该不该为"对话页上的同房间播放"让出声音。
     *
     * 对话页上有两种独立的播放实例：整页壁纸（一条流）和自由浮窗（每窗一条流）。
     * 同一个房间在面板里可能同时也在播 —— 三处都出声就是三重回声。
     *
     * 之所以要按房间逐条问，而不是返回"某个字符串"：壁纸是单例（一个房间），
     * 浮窗可以同时有多个、各播不同房间，用单值表达不了。
     */
    function overlayPlaysRoom(roomId) {
      const room = String(roomId || '')
      if (!room) return false
      if (wallpaperRoom === room) return true
      return floatList.some((w) => w.roomId === room)
    }

    /** 拖动开始时的载荷（dragstart 只有 dataTransfer，塞不进对象）。 */
    let draggingRoom = null

    // ─────────────── M12：拖到对话页的浮动小窗（自由位置） ───────────────
    //
    // 用户 2026-12-08 要求：单路 / 多路的播放窗口都能拖到对话页，**最多 9 个**；
    // 拖进去之后自动缩小、自由停靠，并且保留弹幕与发弹幕。
    //
    // 与 M7 壁纸层的分工（两个入口都要保留，用户明确选了「保留」）：
    //   - 拖**会话标题栏的头像** → 整页壁纸背景（一条流铺满、z-index 为负）；
    //   - 拖**格子上的拖动条** → 自由浮窗（一条流、小窗、压在最上层、可点）。
    //
    // 为什么浮窗不复用壁纸层：两者的层叠方向正好相反。壁纸必须**落在 UI 背后**
    // （挂 body + 负 z-index），浮窗必须**浮在 UI 之上**且可交互，
    // 所以它注册在 `shell.overlay`（frame-wide 浮层）里、z-index 为正。
    const FLOAT_MAX = 9
    /**
     * 小窗默认尺寸。
     *
     * 高度按 16:9 反算：320 × 9/16 = 180，加上顶部条 20 + 页脚 24 + 边框 2 = 226。
     * 取 230 留 4px 余量，画面几乎填满而不出现多余黑边。
     */
    const FLOAT_SIZE = { w: 320, h: 230 }
    /** 浮窗的拖拽 MIME：与壁纸的 MIME 分开，落点才知道要建哪种。 */
    const FLOAT_MIME = 'application/x-dsh-bili-live-cell'

    /** 正在被拖动的格子（格子拖动条 dragstart 时写入，drop 时清掉）。 */
    let draggingCell = null
    /**
     * 落点是不是在**侧栏面板里**（而不是对话页）。
     *
     * 用途只有一个：把「宫格内排序」和「拖到对话页变小窗」区分开。
     * 判据是面板根节点上的标记属性，不依赖宿主的类名（宿主改一次就全崩）。
     */
    function insideBiliPanel(node) {
      // drop 的 target 可能是文本节点（nodeType 3），从它的父元素起步再往上走
      let el = node && node.nodeType === 1 ? node : (node && node.parentElement)
      while (el) {
        if (el.hasAttribute && el.hasAttribute('data-dsh-bili-live-panel')) return true
        el = el.parentElement
      }
      return false
    }
    let floatSeq = 0
    /** 浮窗列表（模块级：overlay 组件由宿主随时挂载，状态不能跟着它走）。 */
    let floatList = []
    const floatSubs = new Set()

    function emitFloats() {
      const snapshot = floatList
      for (const fn of floatSubs) fn(snapshot)
    }

    function subscribeFloats(fn) {
      floatSubs.add(fn)
      return () => { floatSubs.delete(fn) }
    }

    function floatSnapshot() { return floatList }

    /**
     * 把一个格子（房间）加成浮窗。
     *
     * `at` 是落点坐标（拖着松手的位置），用于"自由停在鼠标处"。
     * 超出 9 个返回 null —— 上限与宫格一致，不另造一套规则。
     */
    function addFloatWindow(payload, at) {
      const roomId = String((payload && payload.roomId) || '')
      if (!/^\d{1,12}$/.test(roomId)) return null
      if (floatList.length >= FLOAT_MAX) return null
      floatSeq += 1
      const n = floatList.length
      const win = {
        key: 'f' + floatSeq,
        roomId,
        uname: String((payload && payload.uname) || ''),
        title: String((payload && payload.title) || ''),
        // 落点居中在鼠标处；没给坐标就按序号错开，避免全部叠在一点
        x: at && Number.isFinite(at.x) ? Math.round(at.x) : 24 + (n % 5) * 26,
        y: at && Number.isFinite(at.y) ? Math.round(at.y) : 96 + (n % 5) * 26,
        w: FLOAT_SIZE.w,
        h: FLOAT_SIZE.h,
        muted: false,
      }
      floatList = [...floatList, win]
      emitFloats()
      return win
    }

    function removeFloatWindow(key) {
      const next = floatList.filter((w) => w.key !== key)
      if (next.length === floatList.length) return
      floatList = next
      emitFloats()
    }

    /** 挪动浮窗（自由停靠；边界由组件在渲染时夹取）。 */
    function moveFloatWindow(key, x, y) {
      let changed = false
      floatList = floatList.map((w) => {
        if (w.key !== key) return w
        const nx = Math.round(x)
        const ny = Math.round(y)
        if (nx === w.x && ny === w.y) return w
        changed = true
        return { ...w, x: nx, y: ny }
      })
      if (changed) emitFloats()
    }

    /**
     * 这个浮窗该不该出声。
     *
     * 同一个房间"面板 / 浮窗 / 壁纸"会各开一条流，全都有声就是多重回声。
     * 规则：**同一房间只有最早的那一个浮窗出声**，且壁纸正在播这一间时让给壁纸。
     */
    function floatAudible(key, roomId, snapshot) {
      if (wallpaperRoom && wallpaperRoom === roomId) return false
      const first = (snapshot || floatList).find((w) => w.roomId === roomId)
      return !first || first.key === key
    }

    // ─────────────── 面板同步（模块级，所有路共享） ───────────────

    /**
     * 面板同步间隔（上报给 Host，供模型工具读）。
     *
     * 不再有任何"自动跟播"的偏好键：Solo 与自动导播都已删除，
     * 声音只剩「一键静音」这一个**运行态**开关（不持久化 —— 重启后默认有声音，
     * 这是更安全的缺省：用户不会因为上次静音过就以为插件坏了）。
     */
    const DIRECTOR_POLL_MS = 5000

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
        status: 'idle',      // 最近一次 emit 的状态（只给面板同步读，渲染仍读 React state）
        room: null,          // /room 的结果（标题、开播状态）
        mode: 'live',        // M5: live | rotation | offline | replay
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
        /** 静音前的音量，取消静音时恢复（面板里的 🔊 按钮用） */
        lastVolume: 0.8,
        /**
         * 这一路是否因为「只听这路」被静音。
         *
         * 只用于 UI 提示（按钮上显示「已静音」）。真正的静音是 `<video>.muted`，
         * 与 `volume` 正交 —— 这正是 bug 2 之后的设计：静音不再改写音量。
         */
        soloMuted: false,
        /**
         * 这一路是否被浏览器的自动播放策略拦过。
         *
         * 被拦一次之后视频处于静音播放状态，UI 要据此显示一个**显眼的**
         * "开声音"入口 —— 否则用户只会觉得"怎么没声音"。
         */
        blockedAutoplay: false,
        notes: [],
        subscribers: new Set(),

        emit(patch) {
          // 记一份 play 状态在 player 上：面板同步要把"这一路现在什么样"报给 Host，
          // 而那个轮询跑在 React 之外（闭包里读不到 ui state）。
          // 只记 status / mode 这两个纯标量，别把它变成第二份真相 —— 渲染仍读 state。
          if (patch && typeof patch.status === 'string') this.status = patch.status
          if (patch && typeof patch.mode === 'string') this.mode = patch.mode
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
          this.mode = 'live'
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
        // M5：回放用原生 <video src>，不经过 hls.js；换画质/编码/房间时
        // 必须先卸掉旧的 mp4，否则两次 src 赋值会 race（画面卡在旧一场）。
        if (player.mode === 'replay' || switchingRoom) {
          if (video.src) { video.removeAttribute('src'); video.load() }
          player.hls && (() => { try { player.hls.destroy() } catch { /* 忽略 */ } player.hls = null })()
        }
        player.roomId = roomId
        player.suppressEvents = true
        player.clearNotes()

        if (switchingRoom) {
          stopWatchdog()
          destroyHls()
          player.stream = null
          player.room = null
          player.mode = 'live'
        }

        player.emit({
          status: 'resolving',
          mode: player.mode,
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
          // M5：live_status=0/2 实测无 playurl，Host 返回 reason:'offline'，
          // 客户端接着调 /replay 拿点播回放（对齐官方页面"往期回放"）。
          if (data.reason === 'offline') {
            const mode = data.mode || 'offline'
            player.mode = mode
            if (room) player.emit({ room })
            try {
              const replay = await apiGet('/replay', { roomId })
              if (gen !== player.gen) return
              if (replay && replay.ok) {
                player.mode = 'replay'
                player.stream = replay.stream
                player.emit({
                  status: 'loading', stream: replay.stream, mode: 'replay',
                  room: room || data.room || null,
                  error: null, retryable: false,
                  note: replay.title
                    ? (replay.archiveKind === 'replay' ? '回放中：' : '最近稿件：') + replay.title
                    : '回放中',
                })
                // 回放是点播：不需要直播弹幕，也不需要看门狗的直播恢复；
                // 用原生 <video> 直接挂 mp4 durl（fnval=0 实测可播）。
                player.suppressEvents = false
                const mp4 = replay.stream.url
                if (video.canPlayType('video/mp4')) {
                  video.src = mp4
                  video.play().catch(() => {
                    player.emit({ status: 'paused', note: '浏览器拦截了自动播放，请点画面上的播放键' })
                  })
                  return
                }
                player.emit({ status: 'error', error: '当前浏览器不支持 MP4 回放', retryable: false })
                return
              }
              player.emit({
                status: 'offline',
                error: null, retryable: false,
                note: replay && replay.reason === 'no-replay'
                  ? '该主播暂无可播放的回放'
                  : (replay && replay.error) || (mode === 'rotation' ? '该直播间正在轮播，暂无回放' : '该房间当前未开播'),
              })
              return
            } catch (e) {
              if (gen !== player.gen) return
              player.emit({ status: 'offline', error: null, retryable: false,
                note: '获取回放失败（可能是 B 站风控，稍后重试）：' + String((e && e.message) || e) })
              return
            }
          }
          // 未开播是一个正常状态，不该显示成上游报错串（M4 老路径兜底）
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
            player.emit({ status: 'unauthenticated', mode: 'live', error: data.error, retryable: false })
            return
          }
          player.emit({ status: 'error', mode: 'live', error: data.error || '取流失败', retryable: true })
          return
        }

        const stream = data.stream
        player.qn = qn
        player.codec = wantCodec
        player.mode = 'live'
        player.stream = stream

        if (stream.notes && stream.notes.length) player.addNote(stream.notes.join(' / '))
        // ★ 实际画质只认 current_qn：accept_qn 会谎报
        if (stream.qn < qn) {
          player.addNote('画质受限：请求 ' + qn + '，实际 ' + stream.qn + '（' + stream.qnLabel + '）')
        }

        // 下拉框要显示"实际拿到手的编码"，而不是用户点的那个。
        // HEVC 被探测否决或降级之后，这里会让 UI 跟着回到 AVC。
        player.emit({
          status: 'loading', mode: 'live', stream,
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
              /**
               * 自动播放被拦 → 先静音再试一次。
               *
               * 浏览器的自动播放策略只拦"有声音的自动播放"，静音视频是放行的。
               * 上一版直接放弃、让用户手点，结果就是**面板里一片静止、背景更是全黑**：
               * 用户看到的是"坏了"，而不是"需要点一下"。
               *
               * 所以：先带声音播；被拦就静音重试（画先出来），
               * 并把 `blockedAutoplay` 上报给 UI —— 由 UI 给一个明确的"点一下开声音"。
               */
              video.play().catch(() => {
                player.suppressEvents = false
                if (!player.blockedAutoplay && !video.muted) {
                  player.blockedAutoplay = true
                  video.muted = true
                  // 静音重试：这一拍几乎一定成功，画面先立起来
                  video.play().catch(() => { /* 真放不了，让下面的 paused 兜住 */ })
                  player.emit({
                    status: 'playing',
                    blockedAutoplay: true,
                    note: '浏览器拦截了自动播放，已静音播放；点画面或徽标上的🔇可开声音',
                  })
                  return
                }
                player.emit({ status: 'paused', note: '浏览器拦截了自动播放，请点画面上的播放键' })
              })
            })
          } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            // Safari / WebKit：原生 HLS
            player.suppressEvents = false
            video.src = stream.url
            video.play().catch(() => {
              if (!player.blockedAutoplay && !video.muted) {
                player.blockedAutoplay = true
                video.muted = true
                video.play().catch(() => { /* 忽略 */ })
                player.emit({
                  status: 'playing',
                  blockedAutoplay: true,
                  note: '浏览器拦截了自动播放，已静音播放；点画面或徽标上的🔇可开声音',
                })
                return
              }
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
        if (player.video && player.video.src) { player.video.removeAttribute('src'); player.video.load() }
        player.roomId = ''
        player.stream = null
        player.room = null
        player.mode = 'live'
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


    // ─────────────── M7：壁纸层组件 ───────────────
    /**
     * 把一路直播画在对话页背后。
     *
     * 三条它必须自己负责的事（页面里塞个 video 是不够的）：
     *   1. **自己取流**：不借用侧栏面板那一格的 `<video>` —— 那个元素在
     *      DOM 别处、随时可能被卸载；这里独立取一条流，面板关掉背景也能活。
     *   2. **让外壳让开**：通过 `ctx.theme.overrideTokens` 把 bg 别名词换成
     *      半透明，否则内容区的不透明底色会把整块背景盖死。
     *   3. **可退出**：必须有看得见、点得到的退出方式。这是 §1.4.1 那类教训
     *      —— 关不掉的背景等于把界面变成一个坏掉的应用。
     *   4. **能发弹幕**：用户 2026-12-08 要求——在对话页把直播当背景看时也要能发弹幕，
     *      不必切回右侧面板。徽标里带一个输入框，走与面板同一条 `/danmaku/send` 路由。
     */
    function makeWallpaperLayer(getTheme) {
      function WallpaperLayer() {
        const videoRef = React.useRef(null)
        const channelRef = React.useRef(null)
        const layerRef = React.useRef(null)
        const scrimRef = React.useRef(null)
        const [state, setState] = React.useState({
          room: null, status: 'idle', error: '', fit: 'cover',
          /** 背景这路的音量与静音（与侧栏面板各自独立）。 */
          volume: 0.8, muted: false,
          /** 被浏览器自动播放策略拦过 → 徽标上给一个显眼的"开声音"。 */
          blocked: false,
          /** 登录态：发弹幕需要 B 站账号，退出后输入框消失。 */
          isLogin: false,
          /** 发弹幕草稿 / 发送中 / 错误，与面板里的同名状态彼此独立。 */
          dmInput: '', dmSending: false, dmError: '',
        })

        /**
         * 让外壳透出背景。
         *
         * 只改几个 bg 别名词，且都是**半透明**而不是全透明：
         * 全透明会让侧栏/输入框和视频糊在一起、文字读不清。
         * 用 `overrideTokens` 的好处是它与主题叠加、卸载时自动撤除，
         * 不必自己记"原来是什么色"再手动还原。
         */
        React.useEffect(() => {
          if (!state.room) return () => {}
          const theme = getTheme()
          if (!theme || typeof theme.overrideTokens !== 'function') return () => {}
          const alpha = '.72'
          const surface = (rgb) => ({ light: 'rgba(' + rgb + ',' + alpha + ')', dark: 'rgba(' + rgb + ',' + alpha + ')' })
          return theme.overrideTokens('dsh-bilibili-live', {
            '--dsw-alias-bg-base': { light: 'transparent', dark: 'transparent' },
            '--dsw-alias-bg-layer-1': surface('255,255,255'),
            '--dsw-alias-bg-layer-2': surface('246,246,250'),
            '--dsw-specific-sidebar-fill': surface('250,250,252'),
          })
        }, [state.room])

        /**
         * 媒体层挂到 document.body。
         *
         * 为什么不用 React 的 portal 也不放在 shell.overlay 里：
         * overlayLayer 自己带 z-index:20 + position:absolute，是层叠上下文，
         * 里面任何负 z-index 都逃不出去，视频会盖住整个界面。
         * 只有直接挂 body，z-index:-2 才真的落在 UI 背后。
         *
         * 代价是：这对 DOM 是"宿主不认识的节点"，所以**必须自己保证清理** ——
         * 组件卸载时把两个节点都摘掉，不留孤儿。
         */
        React.useEffect(() => {
          const layer = document.createElement('div')
          layer.className = 'dshbw-layer'
          layer.setAttribute('aria-hidden', 'true')
          const video = document.createElement('video')
          video.playsInline = true
          // ★ 不再默认静音。上一版把背景写成"永远静音"，又没有给开声音的入口，
          //   用户看到的就是"背景没声音" —— 而拖一路直播当背景，本来就是要听的。
          //   自动播放策略可能拦"带声音的自动播放"，那种情况由 play() 里的
          //   静音重试兜住，并把状态报上来让 UI 提示"点一下开声音"。
          video.setAttribute('aria-label', '直播背景')
          layer.appendChild(video)
          document.body.appendChild(layer)

          const scrim = document.createElement('div')
          scrim.className = 'dshbw-scrim'
          scrim.setAttribute('aria-hidden', 'true')
          document.body.appendChild(scrim)

          layerRef.current = layer
          scrimRef.current = scrim
          videoRef.current = video
          // 让取流 effect 知道 video 就绪了
          setState((prev) => ({ ...prev, ready: true }))

          return () => {
            try { layer.remove() } catch { /* 忽略 */ }
            try { scrim.remove() } catch { /* 忽略 */ }
            layerRef.current = null
            scrimRef.current = null
            videoRef.current = null
          }
        }, [])

        // 开合与铺满模式：直接写节点属性（这些节点不在 React 的树里）
        React.useEffect(() => {
          const layer = layerRef.current
          if (!layer) return
          if (state.room) layer.setAttribute('data-on', '')
          else layer.removeAttribute('data-on')
          layer.setAttribute('data-fit', state.fit)
        }, [state.room, state.fit, state.ready])

        /** 起播一路（换房间时先拆旧的，避免两条流同时出声）。 */
        React.useEffect(() => {
          const room = state.room
          const video = videoRef.current
          if (!room || !video) return () => {}
          let alive = true
          const channel = createChannel()
          channelRef.current = channel
          channel.player.video = video
          setState((prev) => ({ ...prev, status: 'resolving', error: '' }))
          const off = channel.player.subscribe((patch) => {
            if (!alive) return
            setState((prev) => {
              const next = { ...prev }
              if (patch.status) next.status = patch.status
              if (patch.error) next.error = String(patch.error)
              if (patch.blockedAutoplay) { next.blocked = true; next.muted = true }
              return next
            })
          })
          // 背景开始播这一间 → 面板里同一间的那一路要把声音让出来（避免双声道）
          wallpaperRoom = String(room.roomId)
          // ★ M12：浮窗层也要重算回声 —— 壁纸现在是"谁在出声"的最大优先级，
          //   它的开关会改变浮窗的 audible 结果。不通知的话浮窗会继续出声。
          emitFloats()
          void channel.play(String(room.roomId), 10000, 0)
          return () => {
            alive = false
            wallpaperRoom = ''
            emitFloats()
            try { off() } catch { /* 忽略 */ }
            try { channel.stopPlayback() } catch { /* 忽略 */ }
            if (channelRef.current === channel) channelRef.current = null
          }
        }, [state.room, state.ready])

        /**
         * 把音量 / 静音状态写进背景 video。
         *
         * 为什么状态放在 React 里而不是直接读 video：徽标要显示当前值，
         * 而 video 不在 React 树里、改它不会触发重渲染。两边都写一次最直白。
         */
        React.useEffect(() => {
          const video = videoRef.current
          if (!video) return
          video.volume = Math.min(1, Math.max(0, state.volume))
          video.muted = Boolean(state.muted)
          // 用户主动开了声音，就不再是"被拦"状态了
          if (!state.muted && state.blocked) setState((prev) => ({ ...prev, blocked: false }))
        }, [state.volume, state.muted])

        /**
         * 切到有声。
         *
         * 这一步必须发生在**用户手势**里（点按钮），否则浏览器仍然拒绝。
         * 所以它是按钮的直接 onClick，不做任何异步绕行。
         */
        function unmute() {
          const video = videoRef.current
          if (video) {
            video.muted = false
            // 音量若被上次的静音重试留在 0，给一个听得见的起点
            if (video.volume === 0) video.volume = 0.8
            const played = video.play()
            if (played && typeof played.catch === 'function') played.catch(() => { /* 忽略 */ })
          }
          setState((prev) => ({ ...prev, muted: false, volume: prev.volume || 0.8, blocked: false }))
        }

        function toggleMute() {
          if (state.muted) { unmute(); return }
          setState((prev) => ({ ...prev, muted: true }))
        }

        /** 接收"把这一路放成背景"的请求（来自会话标题栏头像的拖放）。 */
        React.useEffect(() => {
          const onRequest = (event) => {
            const detail = event && event.detail
            if (!detail || !detail.roomId) {
              setState((prev) => ({ ...prev, room: null, status: 'idle', error: '' }))
              return
            }
            setState((prev) => ({
              ...prev,
              room: { roomId: String(detail.roomId), uname: String(detail.uname || ''), title: String(detail.title || '') },
              status: 'resolving',
              error: '',
              // 换房间 → 清掉上一间的发弹幕草稿和报错，别串台
              dmInput: '', dmError: '',
            }))
          }
          window.addEventListener(WALLPAPER_EVENT, onRequest)
          return () => window.removeEventListener(WALLPAPER_EVENT, onRequest)
        }, [])

        /**
         * 登录态：徽标里的发弹幕框只在登录时出现。
         *
         * 两个来源：
         *   1. 挂载时只读查一次 `/auth/status`（失败就当未登录，不打扰用户）；
         *   2. 面板里扫码登录 / 退出会派发 `AUTH_EVENT`，这里跟着刷新，
         *      不必等用户重新拖一次背景。凭据始终只存在 Host 侧。
         */
        React.useEffect(() => {
          let alive = true
          const refresh = () => {
            apiGet('/auth/status').then((r) => {
              if (alive && r && r.ok) setState((prev) => ({ ...prev, isLogin: !!r.isLogin }))
            }).catch(() => {})
          }
          refresh()
          window.addEventListener(AUTH_EVENT, refresh)
          return () => { alive = false; window.removeEventListener(AUTH_EVENT, refresh) }
        }, [])

        /**
         * 发弹幕：发到当前背景这一间。
         *
         * 走与侧栏面板完全相同的 `/danmaku/send` GET 路由（宿主只接受 GET/HEAD），
         * 成功清空草稿、失败留着草稿并报错（§5.8）。
         */
        async function sendDanmaku() {
          const text = state.dmInput.trim()
          const roomId = state.room && state.room.roomId
          if (!text || !/^\d{1,12}$/.test(String(roomId || ''))) return
          setState((prev) => ({ ...prev, dmSending: true, dmError: '' }))
          const r = await apiGet('/danmaku/send', { roomId: String(roomId), msg: text }).catch((e) => ({
            ok: false, error: String((e && e.message) || e),
          }))
          setState((prev) => r && r.ok
            ? { ...prev, dmSending: false, dmInput: '' }
            : { ...prev, dmSending: false, dmError: (r && r.error) || '发送失败' })
        }

        // 样式只注入一次；卸载时摘掉（不在页面里留孤儿 <style>）
        React.useEffect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-dsh-bilibili-live', 'wallpaper')
          style.textContent = WALLPAPER_CSS
          document.head.appendChild(style)
          return () => { try { style.remove() } catch { /* 忽略 */ } }
        }, [])

        // 只有徽标留在 overlay 里：它本来就该浮在最上层。
        if (!state.room) return null
        const label = (state.room.uname || state.room.roomId)
          + (state.status === 'playing' ? '' : ' · ' + (STATUS_TEXT[state.status] || state.status))

        return h('div', { className: 'dshbw-badge' },
          h('span', { style: { flex: '0 0 auto' } }, '背景：' + label),
          state.error ? h('span', { style: { color: '#ffb4b4', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, state.error) : null,

          /**
           * 发弹幕：用户 2026-12-08 要求——背景看直播时也能发。
           * 仅登录时出现（与面板同一条规则），回车即发；草稿发送失败时保留。
           */
          state.isLogin ? h('input', {
            className: 'dshbw-dm-input',
            value: state.dmInput,
            placeholder: '发弹幕…（回车）',
            'aria-label': '发弹幕到背景直播间',
            title: '发弹幕到背景直播间',
            disabled: state.dmSending,
            maxLength: 100,
            onClick: (e) => e.stopPropagation(),
            onChange: (e) => setState((prev) => ({ ...prev, dmInput: e.target.value, dmError: '' })),
            onKeyDown: (e) => {
              if (e.key === 'Enter') {
                // 别让回车冒泡到宿主层面的快捷键/发送器（徽标在 frame-wide 浮层里）
                e.stopPropagation()
                e.preventDefault()
                void sendDanmaku()
              }
            },
          }) : null,
          state.isLogin ? h('button', {
            style: { ...S.btnPrimary, height: 20, padding: '0 8px', fontSize: 10, flex: '0 0 auto' },
            onClick: () => void sendDanmaku(),
            disabled: state.dmSending || !state.dmInput.trim(),
            'aria-label': '发送弹幕到背景直播间',
            title: '发送弹幕到背景直播间',
          }, state.dmSending ? '…' : '发送') : null,
          state.dmError ? h('span', { className: 'dshbw-dm-err', role: 'alert' }, state.dmError) : null,

          /**
           * 音量：喇叭 + 滑块。背景本来就是拿来听的，这一组控件不是可选项。
           * 静音时按钮变红并写「开声音」——用户第一反应是"怎么没声音"，
           * 这里必须一眼看得到怎么开。
           */
          h('button', {
            style: state.muted
              ? { ...S.btn, height: 20, padding: '0 8px', fontSize: 10, borderColor: '#ff7a7a', color: '#ffd0d0' }
              : { ...S.btn, height: 20, padding: '0 6px', fontSize: 10 },
            onClick: toggleMute,
            title: state.muted ? '背景当前静音，点一下开声音' : '静音背景',
            'aria-label': state.muted ? '开声音' : '静音背景',
            'aria-pressed': state.muted ? 'true' : 'false',
          }, state.muted ? (state.blocked ? '🔇 开声音' : '🔇') : '🔊'),

          h('input', {
            type: 'range', min: 0, max: 1, step: 0.05,
            value: String(state.volume),
            'aria-label': '背景音量',
            title: '背景音量',
            onClick: (e) => e.stopPropagation(),
            onChange: (e) => {
              const v = Number(e.target.value)
              setState((prev) => ({ ...prev, volume: v, muted: v === 0 ? prev.muted : false }))
            },
            style: { width: 72, height: 18, margin: 0, flex: '0 0 auto' },
          }),

          h('button', {
            style: { ...S.btn, height: 20, padding: '0 8px', fontSize: 10 },
            onClick: () => setState((prev) => ({ ...prev, fit: prev.fit === 'cover' ? 'contain' : 'cover' })),
            title: '铺满 / 完整切换',
          }, state.fit === 'cover' ? '完整' : '铺满'),

          h('button', {
            style: { ...S.btn, height: 20, padding: '0 8px', fontSize: 10 },
            onClick: () => setState((prev) => ({ ...prev, room: null, status: 'idle', error: '', blocked: false, dmInput: '', dmError: '' })),
            title: '把背景关掉（直播本身还在侧栏面板里继续）',
          }, '关闭背景'),
        )
      }
      return WallpaperLayer
    }

    // ─────────────── M12：浮动小窗层（自由位置，最多 9 个） ───────────────
    /**
     * 把面板里的格子"搬"到对话页上变成一个小窗。
     *
     * 与壁纸层的三点不同（每一条都是硬需求，不能省）：
     *   1. **浮在 UI 之上**：注册在 `shell.overlay`（frame-wide 浮层）里，z-index 为正。
     *      这与壁纸层相反（壁纸挂 body + 负 z-index 落 UI 背后），两者不能混成一个。
     *   2. **自由停靠**：拖动小窗自己的顶部条挪位置，坐标存在模块级列表里 ——
     *      这个组件会被宿主随时挂载/卸载，状态跟着它会丢。
     *   3. **保留全部功能**：弹幕（自己一条流 → SSE + canvas）、发弹幕、静音、关闭。
     *      弹幕不是"重放面板那一路"，而是这个窗口自己连一条 —— 与壁纸层同一个取舍。
     *
     * 上限 9 个与宫格一致（用户 2026-12-08 明确"最多 9 个都能拖"）。
     */
    function makeFloatLayer(getTheme) {
      /**
       * 单个小窗。
       *
       * 它有自己的一整条链路：取流 channel → <video> → 弹幕 danmaku → canvas，
       * 与面板里的格子完全独立（面板那一路关掉，浮窗还活着）。
       */
      function FloatWindow({ win, audible }) {
        const videoRef = React.useRef(null)
        const dmLayerRef = React.useRef(null)
        const channelRef = React.useRef(null)
        /** 拖动中的偏移（指针相对窗口左上角），拖出小窗也不跳。 */
        const dragRef = React.useRef(null)
        const [ui, setUi] = React.useState({
          status: 'resolving', error: '', watched: '',
          danmakuStatus: 'idle', danmakuEnabled: true,
          dmInput: '', dmSending: false, dmError: '',
          /** 被自动播放策略拦过 → 页脚显示一个显眼的「🔇 开声音」。 */
          blocked: false,
        })

        // ── 取流 + 弹幕：一条独立的流 ──
        React.useEffect(() => {
          const video = videoRef.current
          if (!video) return () => {}
          let alive = true
          const channel = createChannel()
          const dm = createDanmaku()
          channelRef.current = { channel, dm }
          channel.player.video = video
          channel.player.volume = 0.8
          /**
           * ★ 把这一窗弹幕开关的**真实初值**同步进 ui。
           *
           * 不写这一行，ui.danmakuEnabled 会一直是 state 里那个写死的 `true`，
           * 与用户的实际偏好（localStorage 里可能存的是"关"）对不上：
           * 按钮显示"弹幕开"、实际弹幕是关的，点一下又是往回打开。
           */
          setUi((prev) => ({ ...prev, danmakuEnabled: dm.danmaku.enabled }))

          const offPlayer = channel.player.subscribe((patch) => {
            if (!alive) return
            setUi((prev) => {
              const next = { ...prev }
              if (patch.status) next.status = patch.status
              if (patch.error) next.error = String(patch.error)
              if (patch.blockedAutoplay) {
                // 被自动播放策略拦过 → 已经静音播出画面，给小窗一个"点一下开声音"
                next.blocked = true
                next.error = '浏览器拦了自动播放，已静音；点小窗里的 🔊 开声音'
              }
              return next
            })
          })
          const offDm = dm.danmaku.subscribe((patch) => {
            if (!alive) return
            setUi((prev) => {
              const next = { ...prev }
              if (patch.danmakuStatus) next.danmakuStatus = patch.danmakuStatus
              if (patch.watched !== undefined) next.watched = patch.watched
              if (patch.danmakuEnabled !== undefined) next.danmakuEnabled = patch.danmakuEnabled
              return next
            })
          })

          void channel.play(String(win.roomId), 10000, 0).then(() => {
            if (!alive) return
            // 回放不连直播弹幕（与面板同一纪律）
            if (channel.player.mode !== 'replay') dm.connectDanmaku(String(win.roomId))
          })

          return () => {
            alive = false
            try { offPlayer() } catch { /* 忽略 */ }
            try { offDm() } catch { /* 忽略 */ }
            try { dm.detachDanmaku() } catch { /* 忽略 */ }
            try { dm.disconnectDanmaku() } catch { /* 忽略 */ }
            try { channel.stopPlayback() } catch { /* 忽略 */ }
            channelRef.current = null
          }
        }, [win.roomId])

        /** 弹幕 canvas 挂在 stage 里的空容器内部（不归 React 管，见 attachDanmaku）。 */
        React.useEffect(() => {
          const entry = channelRef.current
          const layer = dmLayerRef.current
          if (!entry || !layer) return () => {}
          entry.dm.attachDanmaku(layer, videoRef.current)
          return () => { try { entry.dm.detachDanmaku() } catch { /* 忽略 */ } }
        }, [win.roomId])

        /**
         * 回声控制：同一房间只让最早的那个浮窗出声，壁纸正在播这一间时整窗静音。
         * 只写 `muted`，绝不改 `volume`（AGENTS.md §4 那条坑）。
         */
        React.useEffect(() => {
          const video = videoRef.current
          if (!video) return
          const shouldMute = !audible
          if (video.muted === shouldMute) return
          video.muted = shouldMute
        }, [audible, ui.status])

        // ── 自由拖动：整个窗口跟着指针走 ──
        /**
         * ★ 三个必须同时做到，少一个按钮就点不动（用户 2026-12-08 实测）：
         *
         *   1. **按钮上不启动拖动**。顶部条里嵌着「弹幕开/关」和「×」两颗按钮，
         *      在条上按下会冒泡到这里。如果在条上下手就 `preventDefault` +
         *      `stopPropagation`，按钮的 click 会被吃掉 —— 表现就是"窗口能拖，
         *      但右上角两颗按钮完全没反应"。
         *   2. **不要在按钮上 setPointerCapture**。指针捕获会把随后的
         *      pointerup/click 全部重定向到条元素，按钮再也收不到 click。
         *      （即使不 preventDefault，捕获本身也足够让按钮失效。）
         *   3. **只在真的移动过之后才捕获/拖动**。单纯"按下"不该进入拖动状态。
         */
        function isBarControl(target) {
          let el = target && target.nodeType === 1 ? target : (target && target.parentElement)
          while (el) {
            if (el.getAttribute && el.getAttribute('data-dshfw-control') !== null) return true
            el = el.parentElement
          }
          return false
        }

        function onBarPointerDown(e) {
          // 只有主键（左键）才拖；右键/中键放行
          if (e.button !== undefined && e.button !== 0) return
          // ★ 点在按钮上 → 完全交给按钮，不拦事件、不捕获指针
          if (isBarControl(e.target)) return
          // 拖动起点：记下指针相对窗口左上角的偏移，但**先不捕获**
          dragRef.current = {
            dx: e.clientX,
            dy: e.clientY,
            originX: win.x,
            originY: win.y,
            id: e.pointerId,
          }
        }
        function onBarPointerMove(e) {
          const drag = dragRef.current
          if (!drag) return
          const dx = e.clientX - drag.dx
          const dy = e.clientY - drag.dy
          // 位移过小当作"没拖"，避免手抖就把窗口挪歪 1~2px
          if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return
          if (!drag.moved) {
            drag.moved = true
            /**
             * ★ 到这一步才捕获指针：拖动过程里指针会移出那条 20px 的窄条
             *   （窗口跟着走、鼠标更快），不捕获就会中途丢掉 pointermove。
             *   而按钮在上一步已经被排除、从不进入这里，所以捕获不会波及按钮。
             */
            try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* 忽略 */ }
          }
          // 夹在视口内：窗口不许被拖到完全看不见的地方（否则等于关不掉）
          const maxX = Math.max(0, window.innerWidth - 80)
          const maxY = Math.max(0, window.innerHeight - 40)
          moveFloatWindow(win.key,
            Math.min(maxX, Math.max(-10, drag.originX + dx)),
            Math.min(maxY, Math.max(0, drag.originY + dy)))
        }
        function onBarPointerUp(e) {
          const drag = dragRef.current
          if (!drag) return
          dragRef.current = null
          if (drag.moved) {
            try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* 忽略 */ }
          }
        }

        /** 发弹幕：发到这个窗口自己的房间，与面板同一条路由。 */
        async function sendDanmaku() {
          const text = ui.dmInput.trim()
          if (!text) return
          setUi((prev) => ({ ...prev, dmSending: true, dmError: '' }))
          const r = await apiGet('/danmaku/send', { roomId: String(win.roomId), msg: text })
            .catch((e) => ({ ok: false, error: String((e && e.message) || e) }))
          setUi((prev) => r && r.ok
            ? { ...prev, dmSending: false, dmInput: '' }
            : { ...prev, dmSending: false, dmError: (r && r.error) || '发送失败' })
        }

        const name = win.title || win.uname || win.roomId
        const statusText = ui.status === 'playing' ? '' : (STATUS_TEXT[ui.status] || ui.status)

        return h('div', {
          className: 'dshfw-win',
          style: { left: win.x + 'px', top: win.y + 'px', width: win.w + 'px', height: win.h + 'px' },
        },
          // 顶部条：拖动它就是移动窗口（自由停靠）
          h('div', {
            className: 'dshfw-bar',
            onPointerDown: onBarPointerDown,
            onPointerMove: onBarPointerMove,
            onPointerUp: onBarPointerUp,
            onPointerCancel: onBarPointerUp,
            title: '按住这里拖动，可以把小窗放到任意位置',
            'aria-label': '拖动这个小窗',
          },
            h('span', { className: 'dshfw-name', title: name + (win.title ? ' · ' + win.title : '') },
              name + (statusText ? ' · ' + statusText : '')),
            h('span', {
              className: 'dshfw-name',
              style: { flex: '0 0 auto', opacity: .6, maxWidth: 70 },
              title: ui.watched ? '看过 ' + ui.watched : '',
            }, ui.watched ? '👁 ' + ui.watched : ''),
            h('button', {
              className: 'dshfw-btn',
              // ★ 标记为"控件"：顶部条据此不启动拖动、不拦事件（否则点不动）
              'data-dshfw-control': '',
              onClick: () => {
                const entry = channelRef.current
                if (!entry) return
                entry.dm.setDanmakuEnabled(!entry.dm.danmaku.enabled, entry.channel.player)
              },
              title: ui.danmakuEnabled ? '关闭这一窗的弹幕' : '打开这一窗的弹幕',
            }, ui.danmakuEnabled ? '弹幕开' : '弹幕关'),
            h('button', {
              className: 'dshfw-btn',
              'data-dshfw-control': '',
              onClick: () => removeFloatWindow(win.key),
              title: '关掉这个小窗（直播本身还在侧栏面板里继续）',
              'aria-label': '关掉这个小窗',
            }, '×'),
          ),

          h('div', { className: 'dshfw-stage' },
            h('video', {
              ref: videoRef,
              playsInline: true,
              controls: true,
              // ★ 故意**不**把 muted 写成 React prop：写成 prop 的话每次重渲染
              //   React 都会把它按 audible 重置一遍，用户在小窗里手动静音又会被弹回来。
              //   静音只由下面那条 effect（回声控制）与用户自己的控件决定。
              'aria-label': '直播小窗',
            }),
            // 弹幕 canvas 的容器：attachDanmaku 只往它**内部**塞 canvas
            h('div', { ref: dmLayerRef, className: 'dshfw-dm' }),
            ui.error ? h('div', { className: 'dshfw-stub' }, ui.error) : null,
          ),

          h('div', { className: 'dshfw-foot' },
            h('input', {
              className: 'dshfw-input',
              value: ui.dmInput,
              placeholder: '发弹幕…（回车）',
              'aria-label': '发弹幕到这个直播间',
              disabled: ui.dmSending,
              maxLength: 100,
              onChange: (e) => setUi((prev) => ({ ...prev, dmInput: e.target.value, dmError: '' })),
              onKeyDown: (e) => {
                if (e.key === 'Enter') {
                  e.stopPropagation()
                  e.preventDefault()
                  void sendDanmaku()
                }
              },
            }),
            h('button', {
              className: 'dshfw-send',
              onClick: () => void sendDanmaku(),
              disabled: ui.dmSending || !ui.dmInput.trim(),
            }, ui.dmSending ? '…' : '发送'),
            // 被自动播放拦过 → 必须一眼看得到怎么开声音（点按钮才在用户手势里）
            ui.blocked ? h('button', {
              className: 'dshfw-send',
              onClick: () => {
                const video = videoRef.current
                if (!video) return
                video.muted = false
                if (video.volume === 0) video.volume = 0.8
                const played = video.play()
                if (played && typeof played.catch === 'function') played.catch(() => { /* 忽略 */ })
                setUi((prev) => ({ ...prev, blocked: false, error: '' }))
              },
              title: '浏览器拦了带声音的自动播放，点这里开声音',
            }, '🔇 开声音') : null,
          ),
          ui.dmError ? h('div', { className: 'dshfw-err', role: 'alert' }, ui.dmError) : null,
        )
      }

      /** 浮窗层：订阅模块级列表，画在 overlay 里。 */
      function FloatLayer() {
        const [wins, setWins] = React.useState(() => floatSnapshot())

        React.useEffect(() => subscribeFloats(setWins), [])

        // 样式只注入一次；卸载时摘掉
        React.useEffect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-dsh-bilibili-live', 'float')
          style.textContent = FLOAT_CSS
          document.head.appendChild(style)
          return () => { try { style.remove() } catch { /* 忽略 */ } }
        }, [])

        if (!wins.length) return null
        return h(React.Fragment, null, wins.map((win) =>
          h(FloatWindow, { key: win.key, win, audible: floatAudible(win.key, win.roomId, wins) })))
      }
      return FloatLayer
    }

    // ─────────────── React 组件 ───────────────
    const INITIAL_UI = {
      status: 'idle', mode: 'live', stream: null, room: null, error: null, note: null,
      retryable: false, hevcBlocked: false, effectiveCodec: 0,
      // 被浏览器自动播放策略拦过（面板里要给一个"开声音"的入口）
      blockedAutoplay: false,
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

    // ─────────────── 多路：单元格 ───────────────
    const MAX_CELLS = 9

    /**
     * 布局随格数**自动**决定（用户 2026-12-06 指定，不再有手动选择器）。
     *
     *   - 1 格：单路全尺寸；
     *   - 2 格：**上下两行**（1 列 2 行）—— 面板是窄而高的右侧栏，两格左右并排会
     *     各剩一条细缝，谁都看不清；上下叠放时每一格都能拿到整个面板宽度；
     *   - 3~6 格：左右两列；
     *   - 7~9 格：三列。
     *
     * 为什么按格数而不是按面板尺寸：用户的预期是"开第二路就变竖排"这种**稳定**的
     * 行为，而面板会被随手拉大拉小。按尺寸算会让布局在拖动窗口时反复跳。
     * 紧凑模式（格子小于阈值）另有独立判断，两者不冲突。
     */
    function autoCols(count) {
      const n = Math.max(1, count | 0)
      if (n <= 1) return 1
      if (n === 2) return 1
      if (n <= 6) return 2
      return 3
    }

    /**
     * 把一个元素从 from 挪到 to（拖拽排序的核心，纯函数）。
     *
     * 返回**新数组**，不改入参 —— 顺序是 React 的 key 之外的显式状态，
     * 原地改会让"拖拽中"和"拖拽后"共用同一个引用，渲染就靠运气了。
     *
     * 越界一律夹到合法区间：拖到最前/最后是最常见的两个动作，
     * 而浏览器的 dragover 给出的下标经常是 ±1 越界的。
     */
    function moveItem(list, from, to) {
      const items = Array.isArray(list) ? list.slice() : []
      const n = items.length
      if (n === 0) return items
      const a = Math.max(0, Math.min(n - 1, from | 0))
      const b = Math.max(0, Math.min(n - 1, to | 0))
      if (a === b) return items
      const [moved] = items.splice(a, 1)
      items.splice(b, 0, moved)
      return items
    }

    /**
     * 宫格的几何：几列几行。
     *
     * 抽成纯函数是为了离线自检 —— 这是宫格里唯一"算错了布局就乱"的部分。
     * `cols` 现在只来自 `autoCols(count)`；仍然接受显式参数，是为了让自检能
     * 单独驱动几何换算而不必先造出那么多格子。
     */
    function gridMetrics(count, cols) {
      const n = Math.max(1, count | 0)
      const c = Math.max(1, Math.min(3, (cols === undefined ? autoCols(n) : cols) | 0))
      if (n === 1) return { cols: 1, rows: 1, single: true }
      const effectiveCols = Math.min(c, n)
      return { cols: effectiveCols, rows: Math.ceil(n / effectiveCols), single: false }
    }

    /**
     * 一路 = 一个格子：自己的 video + 弹幕层 + 输入框 + 控制。
     *
     * 关键约束：
     *   - `cell` 对象（channel + dm）由父级 PlayerBody 持有并跨渲染稳定，
     *     所以关掉再开不会丢，切停靠 / 切会话 keepMounted 时 hls 不重建；
     *   - 这个组件**卸载**时（被关掉、或整个面板卸载）才真正停流；
     *   - 不可见就停：父级传 `visible`，格子只管自己那一路。
     *
     * 紧凑布局（用户 2026-12-02 / 2026-12-03 要求）：
     *   - 画质：画面右上角的小菜单（和弹幕开关并排），不占布局行；
     *   - 编码：**容器级**，所有格子统一生效（`codec` 从父级传进来）；
     *   - 音量：用 `<video controls>` 自带的，不再外置滑块；
     *   - 状态 / 发弹幕：压到画面**内部**的底部条里，不占格子高度。
     *
     * ★ 极限尺寸（9 路宫格）另有一套「紧凑模式」：格子小到一套阈值以下时，
     *   工具行与画面上所有浮层**全部收起**，只在右上角留一颗「⋯」，
     *   点开才是操作面板（发弹幕 / 画质 / 播放停止关闭都在里面）。
     *   用户 2026-12-03 截图：9 路时发弹幕框、标题、状态把画面挡得看不清。
     *   判据用**实测格子尺寸**（ResizeObserver），不猜格数 —— 浮窗拉大时 9 路也该显示全控件。
     */
    const COMPACT_W = 260   // 格子宽小于这个值 → 紧凑模式
    const COMPACT_H = 200   // 或高小于这个值

    function ChannelCell({
      cell, visible, active, onActivate, onClose, login, onSendDanmaku, codec, onCodec, hevcOff,
      ducked,
      // ── M9 拖拽排序 ──
      draggable, dragging, dropTarget, onDragStartCell, onDragOverCell, onDropCell, onDragEndCell,
      /** 单路时拖动条仍然存在（拖到对话页用），但格内排序无意义 → 不接落点。 */
      reorderable,
    }) {
      const { channel, dm } = cell
      const { player } = channel
      const { danmaku } = dm
      const videoRef = React.useRef(null)
      const layerRef = React.useRef(null)
      const rootRef = React.useRef(null)
      const [ui, setUi] = React.useState(() => ({ ...INITIAL_UI, danmakuEnabled: danmaku.enabled }))
      const [roomInput, setRoomInput] = React.useState(cell.roomInput || '')
      const [inputError, setInputError] = React.useState('')
      const [qn, setQn] = React.useState(10000)
      const [dmInput, setDmInput] = React.useState('')
      const [dmSending, setDmSending] = React.useState(false)
      const [dmSendError, setDmSendError] = React.useState('')
      const [qnMenu, setQnMenu] = React.useState(false)   // 画质菜单开合
      /** 紧凑模式：格子太小，收起工具行和所有浮层，只留「⋯」 */
      const [compact, setCompact] = React.useState(false)
      /** 紧凑模式下「⋯」点开的面板 */
      const [panelOpen, setPanelOpen] = React.useState(false)
      /**
       * 画面悬停（用户 2026-12-03：信息条移到画面顶部黑色区域，
       * 鼠标悬停播放器时才出现，其他时候隐藏 —— 否则会挡住原生控制条的
       * 音量/全屏/菜单按钮）。
       */
      const [hovered, setHovered] = React.useState(false)

      /** 按格子实测尺寸决定是否紧凑。浮窗拉大/拉小都会重新判。 */
      React.useEffect(() => {
        const el = rootRef.current
        if (!el || typeof window.ResizeObserver !== 'function') return () => {}
        const apply = (w, h) => {
          const next = w < COMPACT_W || h < COMPACT_H
          setCompact((prev) => (prev === next ? prev : next))
        }
        const rect = el.getBoundingClientRect()
        apply(rect.width, rect.height)
        const ro = new window.ResizeObserver((entries) => {
          const box = entries[0] && entries[0].contentRect
          if (box) apply(box.width, box.height)
        })
        ro.observe(el)
        return () => { try { ro.disconnect() } catch { /* 忽略 */ } }
      }, [])

      // 退出紧凑模式时把面板关掉，避免它下次进入紧凑态时又莫名打开
      React.useEffect(() => { if (!compact && panelOpen) setPanelOpen(false) }, [compact, panelOpen])

      React.useEffect(() => player.subscribe((patch) => setUi((prev) => ({ ...prev, ...patch }))), [player])
      React.useEffect(() => danmaku.subscribe((patch) => setUi((prev) => ({ ...prev, ...patch }))), [danmaku])

      // video 元素挂到这一路的 player 上；卸载时才销毁播放器
      React.useEffect(() => {
        const video = videoRef.current
        player.video = video
        const onPlaying = () => { if (!player.suppressEvents) player.emit({ status: 'playing', error: null }) }
        const onWaiting = () => { if (!player.suppressEvents) player.emit({ status: 'buffering' }) }
        const onStalled = () => { if (!player.suppressEvents) player.emit({ status: 'buffering' }) }
        const onPause = () => { if (!player.suppressEvents) player.emit({ status: 'paused' }) }
        /**
         * 用户在原生控制条上拖了音量 → 记回这一路的 player。
         *
         * ★ 这里就是 bug 2 的现场。上一版为了让导播能把声音"压低"，会在代码里
         *   写 `video.volume = 用户音量 × 系数`，于是这个回调会把系数后的值
         *   当成用户的新音量写回 `player.volume` —— 一次跟播就把音量永久改小。
         *
         *   当时的"修法"是记一个 `lastApplied` 去比对，但那只在"写入值恰好没被
         *   浏览器二次调整"时成立，本质上还是在赌时序。真正的修法是**不要为了
         *   静音去改 volume**（改 `muted`）。现在这里恢复成最朴素的一行：
         *   音量变了就是用户改的，如实记下来。
         */
        const onVolumeChange = () => {
          if (!video) return
          if (Math.abs(video.volume - player.volume) > 0.001) {
            player.volume = video.volume
            player.emit({ volume: video.volume })
          }
        }
        if (video) {
          video.addEventListener('playing', onPlaying)
          video.addEventListener('waiting', onWaiting)
          video.addEventListener('stalled', onStalled)
          video.addEventListener('pause', onPause)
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
      }, [player, dm, channel])

      React.useEffect(() => {
        dm.attachDanmaku(layerRef.current, videoRef.current)
        return () => dm.detachDanmaku()
      }, [dm])

      /**
       * 不可见路暂停（省 CPU）。
       *
       * 多路下这一条按格生效：容器折叠 / 切会话时所有格子一起 `visible=false`；
       * 宫格里某一路被"放大"时，其余格子也会收到 `visible=false`。
       * 宿主契约："Docked bodies require expansion and selection"。
       */
      React.useEffect(() => {
        const video = player.video
        if (!visible) {
          if (video) {
            try { video.pause() } catch { /* 忽略 */ }
          }
          dm.disconnectDanmaku()
          dm.stopLoop()
          return
        }
        // M5：回放是点播，不滚直播弹幕（§6.5 M5 首版约定）。
        // 取流未定（resolving/loading/reloading）时先不连，避免"先按直播连上、
        // 结果 /play-url 返回 offline 转回放"留下一条没人收的 SSE。
        const settled = ['playing', 'paused', 'buffering', 'error', 'offline'].includes(ui.status)
        if (player.roomId && player.mode !== 'replay' && settled) dm.connectDanmaku(player.roomId)
      }, [visible, ui.status, player.mode])

      /**
       * 起播一路：手动「播放」按钮与「点主播头像」共用。
       * 回放不连直播弹幕（play() 结束后按 mode 决定）。
       */
      async function startPlayback(roomId, qnValue, codecValue) {
        if (!/^\d{1,12}$/.test(roomId)) {
          setInputError('房间号必须是数字')
          return
        }
        setInputError('')
        setRoomInput(roomId)
        cell.roomInput = roomId
        danmaku.clear()
        dm.disconnectDanmaku()
        await channel.play(roomId, qnValue, codecValue)
        if (player.mode !== 'replay' && visible) dm.connectDanmaku(roomId)
      }

      async function onStart() {
        await startPlayback(roomInput.trim(), qn, codec)
      }

      /**
       * 消费父级的「直接起播」请求（点关注列表 / 顶部头像）。
       *
       * 新格要等 `<video>` 挂上（player.video 非空）才能 play()，否则
       * createChannel().play() 会在 `if (!video) return` 里静默返回 ——
       * 这正是用户看到的"只填了房间号、还得手动点播放"。
       */
      const consumedPlayToken = React.useRef(0)
      React.useEffect(() => {
        const req = cell.pendingPlay
        if (!req || !req.token || req.token === consumedPlayToken.current) return
        consumedPlayToken.current = req.token
        // 消费掉，避免组件重挂载（如切会话）时把旧请求再播一遍
        cell.pendingPlay = null
        let alive = true
        let tries = 0
        const run = () => {
          if (!alive) return
          if (!player.video && tries < 60) {
            tries += 1
            setTimeout(run, 50)
            return
          }
          if (!player.video) return
          void startPlayback(String(req.roomId), Number(req.qn) || 10000, Number(req.codec) || 0)
        }
        run()
        return () => { alive = false }
      }, [cell.pendingPlay])

      /**
       * 应用 Solo 的静音决定（M6，**修掉 bug 2 之后的样子**）。
       *
       * 上一版在这里乘 `DUCK_LEVEL` 写 `video.volume`，于是：
       *   `volumechange` 异步派发 → 回写逻辑把"用户音量 × 0.12"当成用户的新音量
       *   → 一次跟播就把音量永久改小、关掉也恢复不回来。
       *
       * 现在**完全不碰 volume**，只写 `muted`：
       *   - `muted` 是独立于音量的布尔量，写它不会触发"音量被改了"的语义；
       *   - 用户的音量值原封不动存在 `player.volume` 里，取消静音立刻复原；
       *   - 静音也不需要"记住静音前的值"这类还原逻辑，少一整类状态。
       */
      React.useEffect(() => {
        const video = player.video
        if (!video) return
        const shouldMute = Boolean(ducked)
        if (video.muted === shouldMute) return
        video.muted = shouldMute
        // 让 UI 上那两颗按钮跟着显示「已静音」，但**不动** player.volume
        player.emit({ soloMuted: shouldMute })
      }, [ducked, player])

      /**
       * 同一个房间"面板 + 背景"各有一条流 → 会**两路同时出声**（回声）。
       *
       * 背景是有意的另一个播放实例（面板关掉它还要继续），所以不能共享元素；
       * 能做的只是把面板这一路静音，把声音让给背景。
       * 用 `muted` 而不是改音量：与 Solo 一致，不碰用户的音量数值。
       *
       * M12 把这条扩到浮窗：拖到对话页的浮窗是第三个播放实例，
       * 同一个房间同样会回声，所以判据统一走 `overlayPlaysRoom`。
       *
       * ★ 必须订阅浮窗列表：不订阅的话，用户把小窗拖到对话页之后，
       *   这条 effect 没有任何依赖发生变化，面板那一路**不会**让出声音 ——
       *   于是同一间两路同时出声。订阅是这里唯一能听到"浮窗变了"的入口。
       */
      React.useEffect(() => {
        const video = player.video
        if (!video) return undefined
        const apply = () => {
          const roomId = String((player && player.roomId) || '')
          const shouldMute = Boolean(roomId) && overlayPlaysRoom(roomId)
          if (video.muted === shouldMute || ducked) return
          video.muted = shouldMute
          player.emit({ soloMuted: shouldMute })
        }
        apply()
        return subscribeFloats(apply)
      }, [ducked, player, ui.status, ui.mode])

      function onStop() {
        dm.disconnectDanmaku()
        danmaku.clear()
        channel.stopPlayback()
      }

      function onQuality(value) {
        const next = Number(value)
        setQn(next)
        setQnMenu(false)
        if (player.roomId) void channel.play(player.roomId, next, codec)
      }

      /** 发弹幕走父级的（登录态在父级），发到这一路的房间。 */
      async function onSend() {
        const text = dmInput.trim()
        if (!text) return
        const roomId = player.roomId || roomInput.trim()
        if (!/^\d{1,12}$/.test(roomId)) {
          setDmSendError('请先输入数字房间号')
          return
        }
        setDmSending(true)
        setDmSendError('')
        const r = await onSendDanmaku(roomId, text)
        if (r && r.ok) setDmInput('')
        else setDmSendError((r && r.error) || '发送失败')
        setDmSending(false)
      }

      /**
       * 音量（每路独立）。
       *
       * 正常尺寸下用 `<video controls>` 自带的；紧凑模式（9 路）里原生控制条
       * 小到点不着，所以面板里也给一套 —— 用户 2026-12-03 反馈"9 路时找不到调音量的地方"。
       * 两边写的是同一个 `player.volume`，任一入口改都会同步到 `<video>`。
       */
      /**
       * 改这一路的音量。
       *
       * 只有一件事：把值写进 player 和 `<video>`。
       * 不涉及静音（`muted` 由 Solo 那条 effect 管），也不做任何"被压着就乘系数"的
       * 处理 —— 那是 bug 2 的来源，已经删掉。
       */
      function onVolume(value) {
        const next = Math.min(1, Math.max(0, Number(value)))
        player.volume = next
        if (player.video) {
          player.video.volume = next
          // 用户主动拖音量 = 他想听这一路，顺手取消静音（否则拖了没声音，很困惑）
          if (next > 0 && player.video.muted) {
            player.video.muted = false
            player.emit({ soloMuted: false })
          }
        }
        player.emit({ volume: next })
      }

      /** 静音切换（记住静音前的音量，取消静音时恢复）。 */
      function onToggleMute() {
        if (player.volume > 0) {
          player.lastVolume = player.volume
          onVolume(0)
        } else {
          onVolume(player.lastVolume && player.lastVolume > 0 ? player.lastVolume : 0.8)
        }
      }

      /**
       * 刷新 = 重新取流（用户 2026-12-03 要求）。
       *
       * 和「播放」的区别：播放需要输入框里有合法的房间号；刷新直接用**当前在播的**
       * 房间号（`player.roomId`），适用于"画面卡住 / 地址过期"这种情况，
       * 不用重新输房间号。没有在播过就退回输入框里的值。
       */
      function onRefresh() {
        const roomId = player.roomId || roomInput.trim()
        if (!/^\d{1,12}$/.test(roomId)) {
          setInputError('房间号必须是数字')
          return
        }
        setInputError('')
        // 弹幕一起重连：取流换了地址，旧 SSE 留着也是废的
        dm.disconnectDanmaku()
        void channel.play(roomId, qn, codec).then(() => {
          if (player.roomId && player.mode !== 'replay') dm.connectDanmaku(player.roomId)
        })
      }

      function onRetry() {
        const roomId = player.roomId || roomInput.trim()
        if (!/^\d{1,12}$/.test(roomId)) {
          setInputError('房间号必须是数字')
          return
        }
        void channel.play(roomId, qn, codec)
      }

      const statusText = STATUS_TEXT[ui.status] || ui.status
      const playing = ui.status === 'playing' || ui.status === 'buffering' || ui.status === 'paused'
      const blocking = !playing
      const showChip = ui.status === 'buffering' || ui.status === 'reloading'
      const hasRoom = Boolean(ui.room || player.roomId || (ui.status !== 'idle' && ui.status !== 'offline'))
      // 画质菜单里显示"实际到手"的那一档（stream.qn），不是用户请求的 —— accept_qn 会谎报
      const shownQn = ui.stream ? ui.stream.qn : qn

      /**
       * 格子的布局（紧凑版）：
       *
       *   ┌──────────────────────────────┐
       *   │ [房间号] [播放] [停止] [×]   │  ← 工具行，一行
       *   ├──────────────────────────────┤
       *   │ ┌──────────────────┐[画质▾][弹幕 开]│  ← 顶部信息条（悬停才出现）+ 右上角按钮
       *   │ │ 标题 · 状态 · 弹幕 │        │
       *   │ └──────────────────┘        │
       *   │           <video>            │
       *   │  ┌────────────────────────┐  │
       *   │  │ [发弹幕…]        [发送]│  │  ← 发弹幕，在画面内部底部
       *   │  └────────────────────────┘  │
       *   └──────────────────────────────┘
       *
       * 画面占满格子剩下的全部高度（minHeight:0），信息条和发弹幕**不占布局空间**
       * —— 这就是"底部弹幕不被相邻格子遮挡"的解法：不是把行往下挤，
       * 而是让它们浮在画面里面。格子本身 overflow:hidden，任何溢出都被裁在格内。
       *
       * 信息条在**顶部**且只在悬停时出现（用户 2026-12-03）：
       * 之前放底部（bottom:40）仍会压住原生控制条的音量/全屏/菜单按钮；
       * 顶部 + 悬停是唯一既不挡控制条、又保留信息可见性的组合。
       *
       * 音量用 <video controls> 自带的（用户 2026-12-02：外置音量多余）。
       * 编码由父级统一控制，所有格子生效（这里不再有编码下拉）。
       */
      return h('div', {
        ref: rootRef,
        // 整格可点：设为"当前路"；顺带收起紧凑面板 —— 点面板外算"取消"，
        // 这样即使按钮有什么意外，用户点一下画面也能退出（多一条退路）。
        onClick: () => { onActivate(cell.id); setPanelOpen(false) },
        /**
         * 整格作为落点。
         *
         * 只有把手能**发起**拖动，但**接受**落点的必须是整格 —— 用户拖过去时
         * 鼠标大概率在画面中间，而不是在那条 8px 的窄条上。
         * 这两个处理器只在真的有一次内部拖动时生效（`draggable` 为真），
         * 所以不会干扰宿主的文件拖放。
         */
        onDragOver: draggable && reorderable
          ? (e) => {
            if (typeof onDragOverCell === 'function') {
              e.preventDefault()
              if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
              onDragOverCell()
            }
          }
          : undefined,
        onDrop: draggable && reorderable
          ? (e) => {
            if (typeof onDropCell === 'function') {
              e.preventDefault()
              onDropCell(cell.id)
            }
          }
          : undefined,
        style: {
          display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, minHeight: 0,
          // ★ flex:'1 1 auto' 必须写：单路时父容器是 flex column 且只有一个子项，
          //   不写这行格子只按内容高度撑（flex:0 1 auto），画面永远差一截 ——
          //   就是用户 2026-12-02 截图里"默认单窗口没占满、下面空一块"。
          //   多路时父容器是 grid，这条不生效（由 1fr 行高决定），无害。
          flex: '1 1 auto',
          padding: 3, boxSizing: 'border-box', position: 'relative',
          overflow: 'hidden',   // ★ 多宫格时任何溢出都裁在格内，不会压到相邻格子
          // 拖到这一格上方时加一圈高亮：用户得知道"放这里会插到哪个位置"
          border: (dragging || dropTarget)
            ? '2px solid var(--dsw-alias-brand-primary)'
            : (active ? '1px solid var(--dsw-alias-brand-primary)' : '1px solid var(--dsw-alias-border-l1)'),
          opacity: dragging ? 0.55 : 1,
          borderRadius: 4,
          background: 'var(--dsw-alias-bg-layer-2)',
        },
      },
        /**
         * ── 拖拽把手（M9 排序 + M12 拖成浮窗）──
         *
         * ★ 用户 2026-12-08 要求：**单路也要有这条拖动条**，且与多路「同步」——
         *   所以它不再只在多路时出现，单路同样渲染同一条（同样 8px、同样 grab 手感）。
         *   单路时的意义是「拖到对话页变小窗」，多路时两者都可用（见下）。
         *
         * 它仍是**独立的一条窄条**而不是整格可拖：格子里有 video 控件、输入框、
         * 音量滑块，整格可拖会跟它们抢指针。`cursor: grab` 是唯一可靠的提示。
         */
        h('div', {
          draggable: true,
          onDragStart: (e) => {
            // 这条把手一次拖动同时写入两种载荷，落点自己挑认得的那一种：
            //   - 格子上（宫格内）→ 排序
            //   - 对话页（浮窗层）→ 变成小窗
            try {
              e.dataTransfer.effectAllowed = 'copyMove'
              // 某些浏览器要求必须 setData 才会真的开始拖
              e.dataTransfer.setData('text/plain', cell.id)
              const payload = {
                roomId: String(player.roomId || ''),
                // /room 的返回里没有主播昵称（只有 title），所以名字就用标题兜底
                title: String((player.room && player.room.title) || ''),
              }
              draggingCell = payload
              e.dataTransfer.setData(FLOAT_MIME, JSON.stringify(payload))
              if (payload.roomId) {
                e.dataTransfer.setData('text/uri-list', 'https://live.bilibili.com/' + payload.roomId)
              }
            } catch { /* 忽略 */ }
            if (typeof onDragStartCell === 'function') onDragStartCell(cell.id)
          },
          onDragEnd: () => {
            draggingCell = null
            if (typeof onDragEndCell === 'function') onDragEndCell()
          },
          onDragOver: (e) => {
            e.preventDefault()
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
          },
          onDrop: (e) => {
            e.preventDefault()
            e.stopPropagation()
            if (typeof onDropCell === 'function') onDropCell(cell.id)
          },
          title: player.roomId
            ? (draggable
                ? '按住拖到别处调整顺序；拖到对话页会变成一个小窗'
                : '按住拖到对话页，就把它变成一个小窗')
            : '按住这里可以调整顺序；先开播再拖到对话页当小窗',
          'aria-label': '拖动这一格（可排序，也可拖到对话页变成小窗）',
          style: {
            flex: '0 0 auto', height: 8, borderRadius: 3, cursor: 'grab',
            background: dragging
              ? 'var(--dsw-alias-brand-primary)'
              : 'var(--dsw-alias-border-l2)',
            opacity: dragging ? 1 : 0.55,
          },
        }),

        // ── 工具行：房间号 / 播放 / 停止 / 关闭 ──
        // 紧凑模式下整行不渲染：9 路时它折成 3 行，比画面还高。
        !compact && h('div', { style: { ...S.row, gap: 3, flex: '0 0 auto', flexWrap: 'nowrap' } },
          h('input', {
            style: inputError ? S.inputBad : { ...S.input, minWidth: 30, height: 22, padding: '0 6px', flex: '1 1 60px' },
            value: roomInput,
            placeholder: '输入房间号，点击播放开始观看',
            'aria-label': 'B 站直播间房间号',
            onClick: (e) => e.stopPropagation(),
            onChange: (e) => { setRoomInput(e.target.value); if (inputError) setInputError('') },
            onKeyDown: (e) => { if (e.key === 'Enter') void onStart() },
          }),
          h('button', {
            style: { ...S.btnPrimary, height: 22, padding: '0 7px', flex: '0 0 auto' },
            onClick: (e) => { e.stopPropagation(); onStart() },
            disabled: ui.status === 'resolving', title: '播放',
          }, ui.status === 'resolving' ? '…' : '播放'),
          h('button', {
            style: { ...S.btn, height: 22, padding: '0 6px', flex: '0 0 auto' }, title: '停止',
            onClick: (e) => { e.stopPropagation(); onStop() },
            disabled: ui.status === 'idle' && !player.roomId,
          }, '停止'),
          h('button', {
            style: { ...S.btn, height: 22, padding: '0 6px', flex: '0 0 auto' }, title: '关掉这一路',
            onClick: (e) => { e.stopPropagation(); onClose(cell.id) },
            'aria-label': '关掉这一路',
          }, '×'),
        ),
        !compact && inputError && h('div', { style: { ...S.err, fontSize: 10 }, role: 'alert' }, inputError),

        // ── 画面区：占满格子剩下的全部高度 ──
        h('div', {
          style: { ...S.stage, minHeight: compact ? 0 : 120, flex: '1 1 auto' },
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
        },
          h('video', {
            ref: videoRef, style: S.video, controls: true, playsInline: true,
            'aria-label': '直播间画面',
            // 点画面 = 取消面板（但不冒泡给格子，免得视频控件点击被当成换路）
            onClick: (e) => { e.stopPropagation(); setPanelOpen(false) },
          }),
          // 弹幕 canvas 容器
          h('div', {
            ref: layerRef,
            style: { position: 'absolute', inset: 0, zIndex: 1, pointerEvents: 'none', overflow: 'hidden' },
            'aria-hidden': 'true',
          }),

          // ── 正常尺寸下的浮层：画质 / 弹幕开关 / 状态 chip / 底部信息条 / 发弹幕 ──
          !compact && danmakuToggle(ui, () => dm.setDanmakuEnabled(!ui.danmakuEnabled, player)),
          // M5：回放是固定画质的点播流（fnval=0 的 durl），没有档位可切；
          // 显示假画质菜单会让人点了没反应或触发无意义的重取流。
          !compact && ui.mode !== 'replay' && qualityMenu({
            open: qnMenu, qn: shownQn, requested: qn,
            onToggle: () => setQnMenu((v) => !v),
            onPick: onQuality,
          }),

          // 悬停时顶部信息条已经写了完整状态，左上角的小 chip 就收起来，避免叠字
          !compact && showChip && !hovered && h('div', { style: S.chip }, statusText),

          /**
           * 被浏览器拦了自动播放 → 画面在静音播，给一颗显眼的「开声音」。
           *
           * 这是 M8 的修复点：静音重试让画面先出来是对的，但**必须**同时告诉
           * 用户"不是坏了，点这里开声音"，否则用户只会觉得插件没声音。
           * 点击本身就在用户手势里，能真正解除静音。
           */
          !compact && ui.blockedAutoplay && playing && h('button', {
            style: {
              position: 'absolute', left: '50%', top: 8, transform: 'translateX(-50%)', zIndex: 4,
              height: 24, padding: '0 12px', borderRadius: 999, cursor: 'pointer',
              border: '1px solid rgba(255,255,255,.7)',
              background: 'rgba(180,20,30,.86)', color: '#fff',
              font: '600 11px/1 system-ui, -apple-system, sans-serif',
              pointerEvents: 'auto',
            },
            onClick: (e) => {
              e.stopPropagation()
              const v = player.video
              if (v) {
                v.muted = false
                if (v.volume === 0) v.volume = player.volume || 0.8
                const r = v.play()
                if (r && typeof r.catch === 'function') r.catch(() => { /* 忽略 */ })
              }
              player.blockedAutoplay = false
              player.emit({ blockedAutoplay: false, muted: false })
            },
            title: '浏览器拦截了自动播放，这一路现在是静音播放',
            'aria-label': '开声音',
          }, '🔇 点这里开声音'),

          // 阻塞态遮罩（取流中 / 出错 / 未开播）
          blocking && h('div', { style: S.overlay },
            h('div', { style: S.overlayCard },
              // 紧凑模式下状态文字也缩小，别在 9 路的小格子里占满屏
              h('div', { style: { fontSize: compact ? 10 : 12 } }, statusText),
              ui.error && h('div', { style: { marginTop: 6, color: '#ffb4b4', fontSize: 11 } }, String(ui.error)),
              ui.status === 'error' && ui.retryable && h('button', {
                style: { ...S.btn, marginTop: 8, height: 24 },
                onClick: (e) => { e.stopPropagation(); onRetry() },
              }, '重新取流'),
              ui.status === 'unauthenticated' && h('button', {
                style: { ...S.btn, marginTop: 8, height: 24 },
                onClick: () => { window.location.reload() },
              }, '刷新页面'),
            )),

          // ── 顶部信息条（悬停才出现，浮在画面顶部黑色区域，不占布局） ──
          //
          // ★ 用户 2026-12-03 截图：信息条原来在底部（bottom:40），仍然压住了
          //   `<video controls>` 的音量/全屏/菜单按钮。现在改为：
          //     1. **位置**：贴在画面顶部（top:0），从黑到透明的渐变；
          //     2. **出现时机**：鼠标悬停在播放器上才显示，移开隐藏 ——
          //        不悬停时画面完全干净，原生控制条一个像素都不会被挡；
          //     3. **右侧留白**：右上角有画质/弹幕按钮（约 150px），
          //        信息条 right 让出这段，避免压住它们。
          //   紧凑模式依旧不显示（9 路的小格子只留「⋯」）。
          hovered && !compact && hasRoom && h('div', {
            style: {
              position: 'absolute', left: 0, right: 150, top: 0, zIndex: 2,
              padding: '4px 8px 14px', boxSizing: 'border-box',
              background: 'linear-gradient(rgba(0,0,0,.8), rgba(0,0,0,.45) 55%, transparent)',
              color: '#fff', fontSize: 11, lineHeight: 1.35,
              pointerEvents: 'none',
              display: 'flex', flexDirection: 'column', gap: 2,
            },
            onClick: (e) => e.stopPropagation(),
          },
            // 标题行：回放没有直播看门狗，卡住时给一个点得到的手动刷新
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
              ui.room && ui.room.title
                ? h('div', {
                    style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 },
                    title: ui.room.title,
                  }, (ui.room.live ? '● ' : '○ ') + ui.room.title)
                : h('div', { style: { flex: '1 1 auto' } }),
              ui.mode === 'replay' && h('button', {
                style: {
                  flex: '0 0 auto', pointerEvents: 'auto',
                  height: 20, padding: '0 6px', borderRadius: 4, cursor: 'pointer',
                  border: '1px solid rgba(255,255,255,.35)',
                  background: 'rgba(0,0,0,.5)', color: '#fff',
                  font: '10px/1 system-ui, -apple-system, sans-serif',
                },
                onClick: (e) => { e.stopPropagation(); onRefresh() },
              }, '刷新回放'),
            ),
            h('div', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
              statusText +
              (ui.stream && ui.stream.qnLabel
                ? ' · ' + ui.stream.qnLabel + '(' + ui.stream.qn + ') · ' + String(ui.stream.codec || '').toUpperCase() +
                  (ui.stream.media ? ' · ' + ui.stream.media.width + '×' + ui.stream.media.height : '')
                : (ui.mode === 'replay' ? ' · 回放' : '')) +
              ' · 弹幕 ' + danmakuStatusText(ui.danmakuStatus) +
              (ui.watched ? ' · ' + ui.watched : '') +
              (ui.danmakuDetail ? ' · ' + ui.danmakuDetail : '')),
            ui.note && h('div', { style: { color: '#ffd28a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: ui.note }, ui.note),
          ),

          // ── 发弹幕（浮在画面内部、控制条之上；仅当前路 + 有房间 + 登录 + 非紧凑） ──
          !compact && hasRoom && login.isLogin && active && h('div', {
            style: {
              position: 'absolute', left: 6, right: 6, bottom: 40 + 46, zIndex: 3,
              display: 'flex', gap: 4,
              pointerEvents: 'none',
            },
            onClick: (e) => e.stopPropagation(),
          },
            h('input', {
              style: {
                ...S.input, flex: '1 1 auto', minWidth: 0, height: 22, padding: '0 6px',
                background: 'rgba(0,0,0,.55)', color: '#fff', borderColor: 'rgba(255,255,255,.35)',
                fontSize: 11, pointerEvents: 'auto',
              },
              value: dmInput,
              placeholder: '发弹幕…（回车发送）',
              'aria-label': '弹幕内容',
              disabled: dmSending,
              maxLength: 100,
              onChange: (e) => { setDmInput(e.target.value); if (dmSendError) setDmSendError('') },
              onKeyDown: (e) => { if (e.key === 'Enter') void onSend() },
            }),
            h('button', {
              style: { ...S.btnPrimary, flex: '0 0 auto', height: 22, padding: '0 8px', pointerEvents: 'auto' },
              onClick: () => onSend(),
              disabled: dmSending || !dmInput.trim(),
            }, dmSending ? '…' : '发送'),
          ),
          !compact && dmSendError && h('div', {
            style: { ...S.err, fontSize: 10, position: 'absolute', top: 26, left: 6, zIndex: 4, background: 'rgba(0,0,0,.6)', padding: '1px 6px', borderRadius: 3 },
            role: 'alert',
          }, dmSendError),

          // ── 紧凑模式：「⋯」/「×」按钮 + 操作面板 ──
          // 按钮的 zIndex(6) 高于面板(5)，所以面板打开时它仍然可点 ——
          // 这就是"收不回去"的修复点（用户 2026-12-03 截图）。
          compact && h('button', {
            style: panelOpen ? S.cellMenuBtnOpen : S.cellMenuBtn,
            onClick: (e) => { e.stopPropagation(); setPanelOpen((v) => !v) },
            'aria-label': panelOpen ? '收起操作面板' : '这一路的操作',
            'aria-expanded': panelOpen ? 'true' : 'false',
            title: panelOpen ? '收起' : '这一路的操作（发弹幕 / 画质 / 播放停止）',
          }, panelOpen ? '×' : '⋯'),

          compact && panelOpen && h('div', {
            style: S.cellPanel,
            onClick: (e) => e.stopPropagation(),
          },
            // 标题（状态摘要行已删 —— 用户 2026-12-03 反馈"播放中·原画(10000)·弹幕未…"占地方。
            // 这些信息看画面右上角的画质按钮和播放状态就够了）
            ui.room && ui.room.title && h('div', {
              style: { color: '#fff', fontSize: 10, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              title: ui.room.title,
            }, (ui.room.live ? '● ' : '○ ') + ui.room.title),

            // 房间号（可换台）
            h('input', {
              style: { ...S.input, height: 20, padding: '0 5px', fontSize: 10, background: '#222', color: '#fff', borderColor: '#555' },
              value: roomInput,
              placeholder: '输入房间号',
              'aria-label': 'B 站直播间房间号',
              onChange: (e) => { setRoomInput(e.target.value); if (inputError) setInputError('') },
              onKeyDown: (e) => { if (e.key === 'Enter') { void onStart(); setPanelOpen(false) } },
            }),
            h('div', { style: { display: 'flex', gap: 3 } },
              h('button', {
                style: { ...S.btnPrimary, flex: '1 1 0', height: 20, padding: '0 4px', fontSize: 10 },
                onClick: () => { void onStart(); setPanelOpen(false) },
                disabled: ui.status === 'resolving',
              }, '播放'),
              h('button', {
                style: { ...S.btn, flex: '1 1 0', height: 20, padding: '0 4px', fontSize: 10 },
                onClick: () => { onStop(); setPanelOpen(false) },
                disabled: ui.status === 'idle' && !player.roomId,
              }, '停止'),
              // 刷新 = 重新取流（用户 2026-12-03 要求）；不收起面板，方便连点
              h('button', {
                style: { ...S.btn, flex: '0 0 auto', height: 20, padding: '0 5px', fontSize: 10 },
                onClick: (e) => { e.stopPropagation(); onRefresh() },
                disabled: ui.status === 'resolving' || (!player.roomId && !roomInput.trim()),
                title: '重新取流（画面卡住 / 地址过期时用）',
                'aria-label': '重新取流',
              }, '刷新'),
              h('button', {
                style: { ...S.btn, flex: '0 0 auto', height: 20, padding: '0 5px', fontSize: 10 },
                onClick: () => onClose(cell.id),
                title: '关掉这一路',
              }, '×'),
            ),

            // 音量（用户 2026-12-03：9 路时找不到调音量的地方 —— 格子里原生控制条
            // 在这么小的尺寸下几乎点不到，所以面板里必须有一个）
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 4 } },
              h('button', {
                style: { ...S.btn, flex: '0 0 auto', height: 20, padding: '0 5px', fontSize: 10 },
                onClick: (e) => { e.stopPropagation(); onToggleMute() },
                title: player.volume > 0 ? '静音' : '取消静音',
                'aria-label': player.volume > 0 ? '静音' : '取消静音',
              }, player.volume > 0 ? '🔊' : '🔇'),
              h('input', {
                type: 'range', min: 0, max: 1, step: 0.05,
                value: String(typeof ui.volume === 'number' ? ui.volume : player.volume),
                'aria-label': '这一路的音量',
                title: '这一路的音量',
                onClick: (e) => e.stopPropagation(),
                onChange: (e) => onVolume(e.target.value),
                style: { flex: '1 1 auto', minWidth: 0, height: 18, margin: 0 },
              }),
              h('span', { style: { color: 'rgba(255,255,255,.7)', fontSize: 9, flex: '0 0 auto', minWidth: 22, textAlign: 'right' } },
                Math.round((typeof ui.volume === 'number' ? ui.volume : player.volume) * 100) + '%'),
            ),

            // 画质 + 弹幕开关
            h('div', { style: { display: 'flex', gap: 3 } },
              h('select', {
                style: { ...S.select, flex: '1 1 0', height: 20, padding: '0 3px', fontSize: 10, background: '#222', color: '#fff', borderColor: '#555' },
                value: String(shownQn), 'aria-label': '画质',
                onChange: (e) => onQuality(e.target.value),
              }, QN_CHOICES.map(([value, name]) =>
                h('option', { key: value, value: String(value) }, name + ' ' + value))),
              h('button', {
                style: { ...S.btn, flex: '0 0 auto', height: 20, padding: '0 5px', fontSize: 10 },
                onClick: () => dm.setDanmakuEnabled(!ui.danmakuEnabled, player),
              }, ui.danmakuEnabled ? '弹幕开' : '弹幕关'),
            ),

            // 发弹幕
            login.isLogin
              ? h('div', { style: { display: 'flex', gap: 3 } },
                  h('input', {
                    style: { ...S.input, flex: '1 1 0', minWidth: 0, height: 20, padding: '0 5px', fontSize: 10, background: '#222', color: '#fff', borderColor: '#555' },
                    value: dmInput,
                    placeholder: '发弹幕…',
                    'aria-label': '弹幕内容',
                    disabled: dmSending,
                    maxLength: 100,
                    onChange: (e) => { setDmInput(e.target.value); if (dmSendError) setDmSendError('') },
                    onKeyDown: (e) => { if (e.key === 'Enter') void onSend() },
                  }),
                  h('button', {
                    style: { ...S.btnPrimary, flex: '0 0 auto', height: 20, padding: '0 5px', fontSize: 10 },
                    onClick: () => onSend(),
                    disabled: dmSending || !dmInput.trim(),
                  }, dmSending ? '…' : '发送'),
                )
              : h('div', { style: { color: 'rgba(255,255,255,.5)', fontSize: 9 } }, '登录后可发弹幕'),
            dmSendError && h('div', { style: { color: '#ffb4b4', fontSize: 9, lineHeight: 1.3 } }, dmSendError),

          ),
        ),
      )
    }

    /**
     * 画质菜单：画面右上角的小按钮，点开才展开选项。
     *
     * 不用原生 `<select>` —— 原生 select 在多宫格窄格里占一整行，而且样式跟
     * 画面上的浮层不搭。这里用两颗绝对定位的按钮 + 一个浮层列表，
     * `pointerEvents:'auto'`（画面容器本身是 none 的），不挡 `<video controls>`。
     *
     * `qn` 显示"实际到手"那一档（stream.qn），`requested` 才是用户请求的：
     * 两者不一致时按钮上标一个「⚠」，并在菜单里说明"请求 X 实际 Y"。
     */
    function qualityMenu({ open, qn, requested, onToggle, onPick }) {
      const label = (QN_LABEL_OF(qn) || String(qn))
      const limited = requested !== qn
      return h('div', {
        style: { position: 'absolute', top: 8, right: 76, zIndex: 3, pointerEvents: 'auto' },
        onClick: (e) => e.stopPropagation(),
      },
        h('button', {
          style: {
            height: 22, padding: '0 8px', borderRadius: 999, cursor: 'pointer',
            border: '1px solid rgba(255,255,255,.35)',
            background: 'rgba(0,0,0,.62)', color: '#fff',
            font: '11px/1 system-ui, -apple-system, sans-serif',
          },
          onClick: onToggle,
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': '画质',
          title: limited ? '画质受限：请求 ' + requested + '，实际到手 ' + qn : '画质',
        }, (limited ? '⚠ ' : '') + label + ' ▾'),
        open && h('div', {
          style: {
            // 右对齐到按钮、向左展开；窄格里即使左边被裁，右对齐的选项文字仍可读
            position: 'absolute', top: 26, right: 0, width: 112,
            background: 'rgba(20,20,20,.94)', borderRadius: 6, padding: 4,
            border: '1px solid rgba(255,255,255,.18)',
            display: 'flex', flexDirection: 'column', gap: 2,
          },
        },
          QN_CHOICES.map(([value, name]) =>
            h('button', {
              key: value,
              style: {
                height: 24, padding: '0 8px', cursor: 'pointer', textAlign: 'right',
                border: 'none', borderRadius: 4,
                background: value === qn ? 'rgba(255,255,255,.18)' : 'transparent',
                color: value === qn ? '#fff' : 'rgba(255,255,255,.8)',
                font: '11px/1 system-ui, -apple-system, sans-serif',
                whiteSpace: 'nowrap',
              },
              onClick: () => onPick(String(value)),
            }, name + ' ' + value + (value === qn ? ' ✓' : ''))),
          limited && h('div', {
            style: { color: '#ffd28a', fontSize: 10, padding: '4px 6px 2px', lineHeight: 1.3, textAlign: 'right' },
          }, '请求 ' + requested + ' 实际 ' + qn),
        ),
      )
    }
    function QN_LABEL_OF(qn) {
      const row = QN_CHOICES.find(([value]) => value === qn)
      return row ? row[1] : ''
    }


    /**
     * 容器：一个 tab 里放 N 个格子（自定义宫格，最多 9 格）。
     *
     * 布局规则（用户 2026-12-02 定）：
     *   - 只有 1 格：全尺寸，和 M3 的单路面板一样；
     *   - 多格：`cols` 列的 grid，行高 = 容器高度 / 行数，窄栏自然折成竖排；
     *   - 「+ 新开一路」加一格，最多 9；每格自己的「×」关掉它。
     *   - 布局选择器：单路 / 2 列 / 3 列 —— 和格数解耦，用户可以 4 格摆成 2×2
     *     或 1×4（选「单路」= 全部竖排）。
     *
     * 登录态放容器级（所有格子共享一个 B 站账号），发弹幕在格内发、发到该路的房间。
     */
    // ── M5：关注主播监测（纯函数，自检钉死）──
    const FOLLOW_STATUS_TTL = 60 * 1000
    const FOLLOW_LIST_TTL = 10 * 60 * 1000

    /** 三态分组：live(1) / rotation(2) → 在播两组；0 → 未播。返回新数组，不改入参。 */
    function groupFollowings(entries, statuses) {
      const live = []
      const rotation = []
      const offline = []
      for (const entry of Array.isArray(entries) ? entries : []) {
        const mid = String(entry.mid || '')
        const liveStatus = statuses && statuses[mid] ? Number(statuses[mid].live_status) || 0 : 0
        const item = {
          ...entry,
          live_status: liveStatus,
          roomId: statuses && statuses[mid] ? String(statuses[mid].roomId || '') : '',
          title: statuses && statuses[mid] ? String(statuses[mid].title || '') : '',
        }
        if (liveStatus === 1) live.push(item)
        else if (liveStatus === 2) rotation.push(item)
        else offline.push(item)
      }
      return { live, rotation, offline }
    }

    /** 找某一主播是否已经在某格（重复主播只高亮，不重复开）。 */
    function findCellByRoom(list, roomId, mid) {
      const id = String(roomId || '')
      const anchor = String(mid || '')
      if (!id && !anchor) return null
      return (Array.isArray(list) ? list : []).find((c) => {
        // mid 是主播的稳定身份；roomId 可能是短号/长号的不同形态，只作辅助
        if (anchor && String(c.mid || '') === anchor) return true
        if (!id || id === '0') return false
        return String(c.roomInput) === id ||
          String(c.channel && c.channel.player && c.channel.player.roomId) === id
      }) || null
    }

    /** 还能不能再开一格（MAX_CELLS 上限，M4 的 9 格硬约束）。 */
    function canOpenMore(list) {
      return (Array.isArray(list) ? list : []).length < MAX_CELLS
    }

    /**
     * 找一格可以复用的空闲播放器（用户 2026-12-03：
     * "点击主播头像，默认新开一个播放器，而不是用默认的第一个播放器"）。
     *
     * 判据是**这一路当前没有在播**（`player.roomId` 为空）：
     *   - 刚打开面板时的第一格；
     *   - 用户点「停止」/「×」关掉后留下的空格（停止会清 roomId）。
     * 在播/暂停的格子（roomId 非空）不复用 —— 否则点第二个主播会把第一个换掉，
     * 和 M5「多路同时看」的目标冲突。
     */
    function findReusableCell(list) {
      return (Array.isArray(list) ? list : []).find((c) => {
        const p = c && c.channel && c.channel.player
        return Boolean(p) && !p.roomId
      }) || null
    }

    /** 让某一格"直接起播"：写房间号 + 打一个一次性标记，由该格的组件消费。 */
    let playTokenSeq = 0
    function requestCellPlay(cell, roomId, qn, codec) {
      cell.roomInput = String(roomId)
      cell.pendingPlay = {
        roomId: String(roomId),
        qn: Number(qn) || 10000,
        codec: Number(codec) || 0,
        // ★ 每次点击都是新 token：同一格被连续点两次也要重新起播
        token: (playTokenSeq += 1),
      }
      return cell
    }

    // ─────────────── 顶部栏入口：看直播 + 在播头像（M5.1）───────────────
    //
    // 用户要的是「对话主页面顶部有插件入口 + 检测到的开播主播头像」。
    // 宿主 `conversation.session.header.utilities` 是会话标题栏右侧的
    // list slot（schedule-catalog 就注册在这里），红框位置正好是它。
    //
    // 三条纪律：
    //   1. list slot 注册用 `id`，不是 `key`（M4 教训第 1 条）；
    //   2. 头像点击要能跨组件开播 —— 用一个模块级事件 + 待处理队列，
    //      由 PlayerBody 消费，复用 M5 已有的 openFromFollowing（满 9 格/去重都走同一入口）；
    //   3. 轮询只在页面可见时跑，隐藏立即停（§6.3 第 7 条）。
    const HEADER_SLOT = 'conversation.session.header.utilities'
    /**
     * M13：首页（hero 阶段）没有 session header，入口改挂在 hero frame 的 HOC 层。
     * 这个 slot 是 `conversation.content` factory 持有的 root-scoped HOC，
     * 注册字段是 `id`（与 host 的 pixel-whale 层并存），`order` 决定嵌套层级。
     */
    const HOME_FRAME_SLOT = 'conversation.hero.frame'
    const HOME_ENTRY_ID = 'dsh-bilibili-live.home-live-now'
    /** M7：壁纸层的落点（frame-wide 浮层，压到 UI 背后）。 */
    const WALLPAPER_SLOT = 'shell.overlay'
    const WALLPAPER_ENTRY_ID = 'dsh-bilibili-live.wallpaper'
    /**
     * M12：浮动小窗的落点。
     *
     * 同一个 `shell.overlay`，但是**另一个注册 id**：浮窗与壁纸是两种层叠方向
     * 完全相反的东西（浮窗要浮在 UI 之上、可点；壁纸要落在 UI 背后），
     * 混成一个注册会让两套 z-index 与指针策略互相打架。
     */
    const FLOAT_SLOT = 'shell.overlay'
    const FLOAT_ENTRY_ID = 'dsh-bilibili-live.float'
    const HEADER_ENTRY_ID = 'dsh-bilibili-live.live-now'
    const HEADER_POLL_MS = 60 * 1000
    const MAX_HEADER_AVATARS = 5
    const OPEN_ROOM_EVENT = 'dsh-bili-live:open-room'
    /** 登录/退出后通知顶部栏立即刷新，别让用户等下一个 60s。 */
    const AUTH_EVENT = 'dsh-bili-live:auth-changed'
    function requestAuthRefresh() {
      try {
        window.dispatchEvent(new CustomEvent(AUTH_EVENT))
      } catch { /* 无 window 事件环境（自检）忽略 */ }
    }

    /** 点主播后要"在面板里开一路"的请求；队列让多次点击不互相覆盖。 */
    let pendingRooms = []
    function requestOpenRoom(payload) {
      const item = { ...payload, at: Date.now() }
      pendingRooms = pendingRooms.concat(item).slice(-MAX_CELLS)
      try {
        window.dispatchEvent(new CustomEvent(OPEN_ROOM_EVENT, { detail: item }))
      } catch (e) {
        console.warn('[dsh-bili-live] 派发 open-room 失败：' + (e && e.message))
      }
    }
    /** 取走 5 秒内尚未被消费的开播请求（tab 刚打开时事件会早于挂载）。 */
    function takePendingRooms(now = Date.now()) {
      const list = pendingRooms.filter((p) => p && now - p.at <= 5000)
      pendingRooms = []
      return list
    }

    /** 只看在播（live_status=1），按人气降序取前 N 个。 */
    function pickLiveEntries(statuses, limit = MAX_HEADER_AVATARS) {
      const rows = Object.values(statuses || {})
        .filter((s) => Number(s && s.live_status) === 1)
        .sort((a, b) => (Number(b.online) || 0) - (Number(a.online) || 0))
      return { list: rows.slice(0, limit), total: rows.length }
    }

    /**
     * 悬停浮层用：**全部**在播主播（不限 5 个），另带轮播中。
     * 与 `pickLiveEntries` 分开，是因为顶部只放得下 5 个头像，
     * 而悬停浮层要展示"当前所有在播主播"（用户 2026-12-03 需求）。
     */
    function hoverLiveGroups(statuses) {
      const live = []
      const rotation = []
      for (const [mid, row] of Object.entries(statuses || {})) {
        if (!row) continue
        const item = { ...row, mid: String(row.mid || mid) }
        const status = Number(row.live_status) || 0
        if (status === 1) live.push(item)
        else if (status === 2) rotation.push(item)
      }
      live.sort((a, b) => (Number(b.online) || 0) - (Number(a.online) || 0))
      return { live, rotation }
    }

    /** 找当前会话里本插件的 tab 并聚焦；没有就打开一个。 */
    function focusOrOpenLiveTab(right) {
      if (!right) return
      try {
        const rows = right.openTabs && typeof right.openTabs.getSnapshot === 'function'
          ? right.openTabs.getSnapshot() : []
        const mounted = right.mounted && typeof right.mounted.getSnapshot === 'function'
          ? right.mounted.getSnapshot() : undefined
        const mine = rows.find((row) => row.kind === KIND &&
          (mounted === undefined || row.sessionId === mounted))
        if (mine && typeof right.focus === 'function') {
          right.focus(mine.tabId)
          return
        }
      } catch { /* 快照读不到就当没开过 */ }
      try {
        right.openTab(KIND)
      } catch (e) {
        console.warn('[dsh-bili-live] openTab 失败：' + (e && e.message))
      }
    }

    /**
     * 顶部栏入口组件。
     *
     * 未登录 / 没有在播主播时只显示「看直播」按钮（入口本身永远在，
     * 这是 §1.4.1 的教训：入口不能因为没数据就消失）。
     */
    function makeLiveNowEntry(getRight) {
      function LiveNowEntry() {
        const [state, setState] = React.useState({
          ready: false, isLogin: false, statuses: {}, note: '',
        })
        // 悬停浮层（用户 2026-12-03：鼠标停在「看直播」/头像上，下方展示全部在播主播）
        const [hoverOpen, setHoverOpen] = React.useState(false)
        const [hoverPos, setHoverPos] = React.useState(null)
        const wrapRef = React.useRef(null)
        const closeTimer = React.useRef(null)
        const refreshRef = React.useRef(null)
        /** 悬停强制刷新的节流：反复进出顶部栏不能每次都打 B 站（force=1 会绕缓存） */
        const lastHoverRefresh = React.useRef(0)

        React.useEffect(() => {
          let alive = true
          let timer = null
          async function refresh(force) {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
            try {
              const auth = await apiGet('/auth/status')
              if (!alive) return
              if (!auth || !auth.ok || !auth.isLogin) {
                setState({ ready: true, isLogin: false, statuses: {}, note: '' })
                return
              }
              const r = await apiGet('/following/status', force ? { force: '1' } : {})
              if (!alive) return
              if (r && r.ok) {
                setState({ ready: true, isLogin: true, statuses: r.statuses || {}, note: '' })
              } else {
                setState((prev) => ({
                  ...prev, ready: true, isLogin: true,
                  note: r && r.reason === 'unauthorized' ? '' : ((r && r.error) || ''),
                }))
              }
            } catch { /* 顶部栏不打扰用户，等下一轮 */ }
          }
          refreshRef.current = refresh
          void refresh(false)
          timer = setInterval(() => { void refresh(true) }, HEADER_POLL_MS)
          const onVisibility = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') void refresh(true)
          }
          const onAuth = () => { void refresh(true) }
          if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
          window.addEventListener(AUTH_EVENT, onAuth)
          return () => {
            alive = false
            if (timer !== null) clearInterval(timer)
            if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
            window.removeEventListener(AUTH_EVENT, onAuth)
          }
        }, [])

        const live = pickLiveEntries(state.statuses)
        const groups = hoverLiveGroups(state.statuses)

        function clearClose() {
          if (closeTimer.current !== null) {
            clearTimeout(closeTimer.current)
            closeTimer.current = null
          }
        }

        /** 鼠标进入入口：立即展开，并按入口位置把浮层钉在它下面。 */
        function openHover() {
          clearClose()
          const el = wrapRef.current
          if (el && typeof el.getBoundingClientRect === 'function') {
            const r = el.getBoundingClientRect()
            const viewport = (typeof window !== 'undefined' && window.innerWidth) || 0
            setHoverPos({
              top: Math.round(r.bottom + 6),
              right: Math.max(8, Math.round(viewport - r.right)),
            })
          }
          setHoverOpen(true)
          // 悬停时强制刷一次状态，避免"刚开播还要等 60 秒"。
          // 10 秒节流：反复移进移出不能每次 force 打一次 B 站。
          const now = Date.now()
          if (refreshRef.current && now - lastHoverRefresh.current > 10000) {
            lastHoverRefresh.current = now
            refreshRef.current(true)
          }
        }

        /** 鼠标离开：留 220ms，方便从按钮移动到浮层里。 */
        function scheduleClose() {
          clearClose()
          closeTimer.current = setTimeout(() => {
            closeTimer.current = null
            setHoverOpen(false)
          }, 220)
        }

        React.useEffect(() => () => clearClose(), [])

        const openPanel = () => focusOrOpenLiveTab(getRight())
        const playEntry = (item) => {
          if (!item || !item.roomId) return
          focusOrOpenLiveTab(getRight())
          requestOpenRoom({
            mid: String(item.mid || ''),
            roomId: String(item.roomId || ''),
            uname: item.uname || '',
          })
          setHoverOpen(false)
        }

        const row = (item) => {
          const name = String(item.uname || '') || String(item.mid || '')
          const title = String(item.title || '')
          return h('button', {
            key: 'hover-' + String(item.mid),
            style: S.hoverItem,
            title: name + (title ? ' · ' + title : '') + '（也可以拖到对话页当背景）',
            draggable: true,
            onDragStart: (e) => {
              const payload = {
                roomId: String(item.roomId || ''),
                uname: String(item.uname || ''),
                title: String(item.title || ''),
              }
              draggingRoom = payload
              try {
                e.dataTransfer.setData(WALLPAPER_MIME, JSON.stringify(payload))
                e.dataTransfer.setData('text/uri-list', 'https://live.bilibili.com/' + payload.roomId)
                e.dataTransfer.effectAllowed = 'copy'
              } catch { /* 忽略 */ }
            },
            onDragEnd: () => { draggingRoom = null },
            onClick: () => playEntry(item),
          },
            h('span', { style: S.hoverAvatar },
              item.face
                ? h('img', { src: item.face, alt: '', style: S.hoverAvatarImg })
                : h('span', {
                    style: {
                      ...S.hoverAvatarImg, display: 'block', textAlign: 'center', lineHeight: '24px',
                      background: 'var(--dsw-alias-bg-layer-2)', fontSize: 10,
                      color: 'var(--dsw-alias-label-secondary)',
                    },
                  }, '播'),
              h('span', { style: S.headerDot }),
            ),
            h('span', { style: S.hoverName }, name),
            title ? h('span', { style: S.hoverTitle }, title) : null,
          )
        }

        const hoverBody = !state.isLogin
          ? h('div', { style: S.hoverEmpty }, '登录 B 站后，这里会列出所有正在直播的主播')
          : (groups.live.length + groups.rotation.length === 0
              ? h('div', { style: S.hoverEmpty }, '关注的主播当前都不在直播')
              : [
                  groups.live.length > 0 && h('div', { key: 'live' },
                    h('div', { style: S.hoverGroupTitle }, '正在直播（' + groups.live.length + '）'),
                    groups.live.map(row),
                  ),
                  groups.rotation.length > 0 && h('div', { key: 'rotation' },
                    h('div', { style: S.hoverGroupTitle }, '轮播中（' + groups.rotation.length + '）'),
                    groups.rotation.map(row),
                  ),
                ])

        return h('div', {
          ref: wrapRef,
          style: S.headerEntry,
          onMouseEnter: openHover,
          onMouseLeave: scheduleClose,
        },
          h('button', {
            style: S.headerEntryBtn,
            onClick: openPanel,
            title: '打开 B 站直播面板；鼠标悬停可看全部在播主播',
          }, '看直播'),
          live.list.map((entry) => {
            const label = entry.uname + (entry.title ? ' · ' + entry.title : '')
            return h('button', {
              key: String(entry.mid),
              style: { ...S.headerAvatar, cursor: 'grab' },
              title: label + '（点一下开播；也可以拖到对话页当背景）',
              'aria-label': label,
              // ★ M7：把头像拖到对话内容区 = 设成背景（见 WallpaperLayer）
              draggable: true,
              onDragStart: (e) => {
                const payload = {
                  roomId: String(entry.roomId || ''),
                  uname: String(entry.uname || ''),
                  title: String(entry.title || ''),
                }
                draggingRoom = payload
                try {
                  // 自定义 MIME 让宿主的附件拖放忽略它，我们的人也认得出
                  e.dataTransfer.setData(WALLPAPER_MIME, JSON.stringify(payload))
                  e.dataTransfer.setData('text/uri-list', 'https://live.bilibili.com/' + payload.roomId)
                  e.dataTransfer.effectAllowed = 'copy'
                } catch { /* 某些环境不给 setData，靠 draggingRoom 兜底 */ }
              },
              onDragEnd: () => { draggingRoom = null },
              onClick: () => playEntry(entry),
            },
              entry.face
                ? h('img', {
                    src: entry.face, alt: '',
                    style: { width: 20, height: 20, borderRadius: '50%', objectFit: 'cover', display: 'block' },
                  })
                : h('span', {
                    style: {
                      width: 20, height: 20, borderRadius: '50%', display: 'block',
                      background: 'var(--dsw-alias-bg-layer-2)',
                      color: 'var(--dsw-alias-label-secondary)',
                      fontSize: 10, lineHeight: '20px', textAlign: 'center',
                    },
                  }, '播'),
              h('span', { style: S.headerDot }),
            )
          }),
          live.total > live.list.length
            ? h('span', {
                style: S.headerMore,
                title: '还有 ' + (live.total - live.list.length) + ' 位在播，悬停查看全部',
              }, '+' + (live.total - live.list.length))
            : null,

          // ── 悬停浮层：全部在播主播 ──
          hoverOpen && h('div', {
            style: { ...S.hoverPopover, top: hoverPos ? hoverPos.top : 40, right: hoverPos ? hoverPos.right : 8 },
            onMouseEnter: clearClose,
            onMouseLeave: scheduleClose,
          },
            hoverBody,
            state.isLogin && h('div', { style: S.hoverFooter }, '点击任意主播，直接在右侧面板开播'),
          ),
        )
      }
      return LiveNowEntry
    }

    /**
     * M13：首页（`conversation.hero.frame` 的 hero 阶段）补一个右上角落点。
     *
     * 会话页的入口在 `conversation.session.header.utilities`，那条只在
     * 「有会话且非 blank」时渲染；首页的 header 是空的，所以必须在 hero
     * 层补同一个 LiveNowEntry，用户才不会觉得「装了插件但首页看不到」。
     *
     * 用 `display: contents` 包一层，和宿主 PixelWhale 的做法一致 —— 不参与
     * 布局，不改变滚动容器的 flex 结构。只在 hero 为真时渲染入口，避免与
     * 会话页 utilities 里的那一份同时在场。
     */
    function makeHomeTopRightEntry(getRight) {
      const Entry = makeLiveNowEntry(getRight)
      function HomeTopRightFrame(props) {
        const hero = Boolean(props && props.hero)
        return h('div', { style: { display: 'contents' } },
          hero ? h('div', { style: S.homeTopRight }, h(Entry)) : null,
          props && props.children,
        )
      }
      return HomeTopRightFrame
    }

    function PlayerBody(props) {
      const tabInfo = useTabInfoSafe(props)
      const navigation = tabInfo && tabInfo.tab && tabInfo.tab.navigation
      const visible = tabInfo && tabInfo.tab ? tabInfo.tab.visible !== false : true

      // ── 格子表：跨渲染稳定，关掉再开不丢 ──
      const cellsRef = React.useRef(null)
      if (cellsRef.current === null) {
        const first = { id: 'c1', channel: createChannel(), dm: createDanmaku(), roomInput: '' }
        cellsRef.current = { next: 2, list: [first] }
      }
      const store = cellsRef.current
      const [cells, setCells] = React.useState(store.list)
      /**
       * 布局**派生**自格数，不再有 state、也不再持久化偏好。
       * （旧版有「单路 / 2 列 / 3 列」选择器和 localStorage 键；
       *   用户 2026-12-06 要求按格数自动决定，选择器一并去掉。）
       */
      const cols = autoCols(cells.length)
      const [activeId, setActiveId] = React.useState(store.list[0] ? store.list[0].id : '')

      // ── M3：登录态 / 扫码对话框（容器级，所有格子共享）──
      const [login, setLogin] = React.useState({ isLogin: false, uname: '', mid: '' })
      const [loginDialog, setLoginDialog] = React.useState(null)
      const pollTimer = React.useRef(null)

      // ── M5：关注列表下拉栏 ──
      const [followingOpen, setFollowingOpen] = React.useState(false)
      const [following, setFollowing] = React.useState({ entries: [], total: 0, truncated: false })
      const [statuses, setStatuses] = React.useState({})
      const [followingLoading, setFollowingLoading] = React.useState(false)
      const [followingError, setFollowingError] = React.useState('')
      const followTimer = React.useRef(null)
      const followListAt = React.useRef(0)
      const followStatusAt = React.useRef(0)
      const statusesRef = React.useRef({})

      /** 挂载时查一次登录态（只读，失败就当未登录，不打扰用户）。 */
      React.useEffect(() => {
        let alive = true
        apiGet('/auth/status').then((r) => {
          if (alive && r && r.ok) setLogin({ isLogin: !!r.isLogin, uname: r.uname || '', mid: r.mid || '' })
        }).catch(() => {})
        return () => { alive = false }
      }, [])

      // M5：tab 不可见 → 下拉栏轮询停止（与弹幕同一纪律，§6.3 第 7 条）；
      // 重新可见且下拉栏仍开着 → 恢复轮询，不能让红点永远停住。
      React.useEffect(() => {
        if (!visible) {
          stopFollowPoll()
        } else if (followingOpen) {
          stopFollowPoll()
          followTimer.current = setInterval(() => { void loadStatuses(true) }, FOLLOW_STATUS_TTL)
        }
        return () => stopFollowPoll()
      }, [visible, followingOpen])

      // 首次带房间号打开（openTab 的 params）→ 填进第一格
      React.useEffect(() => {
        const roomId = navigationRoomId(navigation)
        if (!roomId) return
        const first = cellsRef.current.list[0]
        if (first && !first.roomInput) first.roomInput = roomId
        // 只在首次拿到房间号时触发
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      function addCell() {
        const s = cellsRef.current
        if (s.list.length >= MAX_CELLS) return
        const cell = { id: 'c' + s.next, channel: createChannel(), dm: createDanmaku(), roomInput: '' }
        s.next += 1
        s.list = [...s.list, cell]
        setCells(s.list)
        setActiveId(cell.id)
        // 布局随格数自动变（1→单路、2→上下、3~6→两列、7~9→三列），
        // 不需要在这里手动切任何东西。
      }

      function removeCell(id) {
        const s = cellsRef.current
        const next = s.list.filter((c) => c.id !== id)
        // 至少留一格：全关掉等于关 tab，用 tab 自己的 ×
        if (next.length === 0) return
        // 被关的格子由 React 卸载 → 它的 cleanup effect 会停流、拆 canvas、断 SSE。
        // 这里只需要把它从表里摘掉；不手动 destroy，避免和 effect 的清理双跑。
        s.list = next
        setCells(next)
        if (activeId === id) setActiveId(next[0].id)
        // 回到单路时布局自动回到全尺寸，同样不需要手动处理
      }

      // ── M3：登录操作（容器级）──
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
          pollTimer.current = setInterval(async () => {
            const p = await apiGet('/auth/poll', { key: r.qrcodeKey }).catch(() => null)
            if (!p || !p.ok) return
            if (p.status === 'success') {
              stopPoll()
              setLogin({ isLogin: !!p.isLogin, uname: p.uname || '', mid: p.mid || '' })
              setLoginDialog(null)
              // M5.1：顶部栏头像立即刷新，不等下一个 60s
              requestAuthRefresh()
              // 登录态变了 → 所有在播的格子重连弹幕 + 重新取流（原画）
              for (const c of cellsRef.current.list) {
                c.dm.disconnectDanmaku()
                if (c.channel.player.roomId) void c.channel.play(c.channel.player.roomId, 10000, c.channel.player.codec)
              }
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
        stopFollowPoll()
        setFollowingOpen(false)
        followListAt.current = 0
        followStatusAt.current = 0
        setFollowing({ entries: [], total: 0, truncated: false })
        statusesRef.current = {}
        setStatuses({})
        await apiGet('/auth/logout').catch(() => {})
        setLogin({ isLogin: false, uname: '', mid: '' })
        // M5.1：顶部栏头像立即撤掉
        requestAuthRefresh()
        for (const c of cellsRef.current.list) {
          c.dm.disconnectDanmaku()
          if (c.channel.player.roomId) void c.channel.play(c.channel.player.roomId, 10000, c.channel.player.codec)
        }
      }

      React.useEffect(() => () => { stopPoll(); stopFollowPoll() }, [])

      // ── M5：关注列表 / 状态轮询 ──
      function stopFollowPoll() {
        if (followTimer.current !== null) {
          clearInterval(followTimer.current)
          followTimer.current = null
        }
      }

      async function loadFollowing(force) {
        const now = Date.now()
        if (!force && followListAt.current && now - followListAt.current < FOLLOW_LIST_TTL) return
        setFollowingLoading(true)
        setFollowingError('')
        try {
          const r = await apiGet('/following', force ? { force: '1' } : {})
          if (!r || !r.ok) {
            setFollowingError(r && r.reason === 'unauthenticated-bili' ? '请先登录 B 站账号' : (r && r.error) || '获取关注列表失败')
            return
          }
          followListAt.current = Date.now()
          setFollowing({ entries: r.entries || [], total: r.total || 0, truncated: !!r.truncated })
          // 首次拉到列表时若还没有任何状态（Host 侧也没有关注缓存），
          // 用显式 mid 再刷一次，避免分组全落在"暂未直播"。
          if (followingOpen && Object.keys(statusesRef.current).length === 0 && (r.entries || []).length) {
            void apiGet('/following/status', { force: '1', mid: r.entries.map((e) => String(e.mid)) })
              .then((s) => {
                if (s && s.ok) {
                  followStatusAt.current = Date.now()
                  statusesRef.current = s.statuses || {}
                  setStatuses(statusesRef.current)
                }
              })
              .catch(() => {})
          }
        } catch (e) {
          setFollowingError('获取关注列表失败：' + String((e && e.message) || e))
        } finally {
          setFollowingLoading(false)
        }
      }

      async function loadStatuses(force) {
        const now = Date.now()
        if (!force && followStatusAt.current && now - followStatusAt.current < FOLLOW_STATUS_TTL) return
        try {
          // 把当前已知的 mid 显式带上：下拉栏刚打开、列表还在加载时，
          // Host 侧的关注缓存可能还是空的，不能因此把状态当成"未登录"。
          const mids = (following.entries || []).map((e) => String(e.mid)).filter(Boolean)
          const params = force ? { force: '1' } : {}
          if (mids.length) params.mid = mids
          const r = await apiGet('/following/status', params)
          if (r && r.ok) {
            followStatusAt.current = Date.now()
            statusesRef.current = r.statuses || {}
            setStatuses(statusesRef.current)
          }
        } catch { /* 状态刷新失败不打扰用户，等下一轮 */ }
      }

      /** 点头像：打开下拉栏并立即强制刷新状态；再点一次关闭并停止轮询。 */
      function toggleFollowing() {
        if (followingOpen) {
          setFollowingOpen(false)
          stopFollowPoll()
          return
        }
        setFollowingOpen(true)
        setFollowingError('')
        void loadFollowing(false)
        void loadStatuses(true)
        // 轮询由 [visible, followingOpen] 的 effect 统一启停（见上方），
        // 避免"隐藏时清了定时器、恢复可见却再也不重启"的死角。
      }

      /**
       * 点主播：**优先复用空闲的播放器**（第一格优先），没有空闲的才新开一格；
       * 已开过只高亮；满 9 格给提示。
       *
       * 用户 2026-12-03 的两个要求：
       *   1. 不要总是新开播放器 —— 有空格就用空格（默认的第一格）；
       *   2. 点了就**直接起播**，不是只填房间号让用户再点「播放」。
       *
       * ★ 为什么不能在这里直接 `channel.play()`：
       *   新格的 ChannelCell 还没挂载，`player.video` 是 null，play() 会直接 return。
       *   所以统一写 `cell.pendingPlay`，由格子的组件在挂载/更新后消费并起播。
       */
      function openFromFollowing(entry) {
        const roomId = String(entry.roomId || '')
        if (!roomId) return
        const s = cellsRef.current
        const existing = findCellByRoom(s.list, roomId, entry.mid)
        if (existing) {
          setActiveId(existing.id)
          setFollowingOpen(false)
          stopFollowPoll()
          return
        }

        // ① 有空闲播放器（第一格优先）→ 复用它
        const reusable = findReusableCell(s.list)
        if (reusable) {
          reusable.mid = String(entry.mid || '')
          requestCellPlay(reusable, roomId, 10000, codec)
          setCells([...s.list])
          setActiveId(reusable.id)
          setFollowingOpen(false)
          stopFollowPoll()
          return
        }

        // ② 都在播 → 新开一格（最多 9 格）
        if (!canOpenMore(s.list)) {
          setFollowingError('最多 9 路，请先关掉一格再开')
          return
        }
        const cell = {
          id: 'c' + s.next, channel: createChannel(), dm: createDanmaku(),
          roomInput: roomId, mid: String(entry.mid || ''),
        }
        s.next += 1
        requestCellPlay(cell, roomId, 10000, codec)
        s.list = [...s.list, cell]
        setCells(s.list)
        setActiveId(cell.id)
        setFollowingOpen(false)
        stopFollowPoll()
      }

      // ── M5.1：顶部栏头像点击 → 复用同一个开播入口 ──
      // 头部组件与 PlayerBody 不在同一棵子树，用模块级事件 + 队列传递；
      // tab 是点开后才 mount 的，事件可能早于挂载，所以挂载时也要消费一次队列。
      const openFromHeaderRef = React.useRef(null)
      openFromHeaderRef.current = openFromFollowing
      React.useEffect(() => {
        const handle = (payload) => {
          if (!payload || !payload.roomId) return
          openFromHeaderRef.current({
            mid: String(payload.mid || ''),
            roomId: String(payload.roomId || ''),
            uname: String(payload.uname || ''),
          })
        }
        const onEvent = () => {
          for (const item of takePendingRooms()) handle(item)
        }
        window.addEventListener(OPEN_ROOM_EVENT, onEvent)
        for (const item of takePendingRooms()) handle(item)
        return () => window.removeEventListener(OPEN_ROOM_EVENT, onEvent)
      }, [])

      /** 发弹幕：格子调它，发到各自房间；失败不清空草稿（§5.8）。 */
      async function sendDanmaku(roomId, text) {
        try {
          return await apiGet('/danmaku/send', { roomId, msg: text })
        } catch (e) {
          return { ok: false, error: String((e && e.message) || e) }
        }
      }

      // ─────────────────────────── M9 · 声音 ───────────────────────────
      //
      // 用户 2026-12-06：删掉「全部出声 / 只听这路」那套，换成一个**一键静音**。
      //
      // 理由和之前砍掉自动导播是同一个：那套按钮的语义是"焦点决定听谁"，
      // 而要听谁其实一句话就够 —— 要么都听，要么都别听。
      // 多路静音之后想单听某一路，用那一格自带的音量/静音即可，不需要额外的全局模式。
      //
      // 所以这里只剩一个布尔：muteAll。它只写 `<video>.muted`，
      // **不碰任何一格的 volume** —— 取消静音时每一路自动回到用户自己的音量。
      const [muteAll, setMuteAll] = React.useState(false)
      const activeIdRef = React.useRef(activeId)
      activeIdRef.current = activeId

      function toggleMuteAll() {
        setMuteAll((prev) => !prev)
      }

      /**
       * 点格子 = 切焦点（只影响高亮边框和「当前路」的发弹幕框）。
       *
       * 不再联动声音：一键静音是全局的，跟焦点无关。
       */
      function activateCell(id) {
        setActiveId(id)
        activeIdRef.current = id
      }

      // ── 拖拽排序（用户 2026-12-06 要求）──
      //
      // 为什么用原生 HTML5 拖放而不是指针事件手搓：格子内部有 `<video controls>`、
      // 输入框、滑块。手搓的 pointer 拖拽要么和它们抢事件，要么需要给每个子元素
      // 加"不拖"标记 —— 而原生 drag 只从我们指定的 handle 发起，天然不打架。
      //
      // 做法：**拖拽把手是格子顶部的一条窄条**，不是整个格子。整格可拖会让
      // 用户想选中标题文字或点输入框时误触发拖动。
      const [dragId, setDragId] = React.useState('')
      const [dropIndex, setDropIndex] = React.useState(-1)

      /** 把 from 那一格挪到 to 位置，并保持焦点不变。 */
      function reorderCell(fromId, to) {
        const s = cellsRef.current
        const from = s.list.findIndex((c) => c.id === fromId)
        if (from < 0) return
        const next = moveItem(s.list, from, to)
        if (next.length !== s.list.length) return
        // 顺序没变就别 setState（拖回原处会产生一次无意义的重渲染）
        if (next.every((c, i) => c === s.list[i])) return
        // ★ 原地替换 list 并保持**同一批 cell 对象**：React 的 key 仍是 cell.id，
        //   所以重排只移动 DOM 顺序，`<video>` / hls / 弹幕 canvas 都不会被重建。
        s.list = next
        setCells(next)
      }

      function endDrag() {
        setDragId('')
        setDropIndex(-1)
      }

      /**
       * 面板同步：只做两件事 —— 上报"此刻有什么"，取走模型的排队指令。
       *
       * 不再参与任何自动决策（那是上一版导播台的事）。上报仍要保留，
       * 因为 `bili_panel_watch` / `bili_panel_cut` 这两个工具靠它工作。
       * 每 5 秒一次，页面不可见就停（与弹幕同一纪律）。
       */
      React.useEffect(() => {
        if (!visible) return () => {}
        let alive = true
        const tick = async () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          const report = cellsRef.current.list.map((c) => ({
            id: c.id,
            roomId: String((c.channel.player && c.channel.player.roomId) || ''),
            label: String((c.channel.player && c.channel.player.room && c.channel.player.room.title) || ''),
            mode: String((c.channel.player && c.channel.player.mode) || 'live'),
            status: String((c.channel.player && c.channel.player.status) || ''),
          }))
          const r = await apiGet('/panel/sync', {
            cells: JSON.stringify(report),
            cols: String(cols),
            active: String(activeIdRef.current || ''),
          }).catch(() => null)
          if (!alive || !r || !r.ok) return

          // 模型排队的指令：切到某一路。走的还是 activateCell，Solo 会跟着动。
          for (const cmd of r.commands || []) {
            if (cmd && cmd.kind === 'focus' && cmd.roomId) {
              const target = cellsRef.current.list.find((c) =>
                String((c.channel.player && c.channel.player.roomId) || '') === String(cmd.roomId))
              if (target) activateCell(target.id)
            }
          }
        }
        void tick()
        const timer = setInterval(() => { void tick() }, DIRECTOR_POLL_MS)
        return () => { alive = false; clearInterval(timer) }
      }, [visible, cols])

      const m = gridMetrics(cells.length, cols)
      // 只有 1 格才是"全尺寸单路"；多格哪怕选「单路」(1 列) 也是竖排宫格，
      // 每格平分高度 —— 否则用户选单路时第二格会消失。
      const single = cells.length === 1

      /**
       * 编码（容器级，所有格子统一生效；用户 2026-12-02 要求）。
       *
       * 真相来源只有一个：`codec` 这个 state。改它时对**所有在播的格子**用新编码
       * 重取流；还没起播的格子下次 play() 自然用它。
       *
       * 置灰条件：本机 MSE 不支持 HEVC（会话级探测结论），或任何一格已经 HEVC
       * 解码失败过（保守：只要有一格失败，就统一劝退，避免别的格再撞一次）。
       */
      const [codec, setCodec] = React.useState(0)
      const hevcOff = hevcSupportedCache === false || cells.some((c) => c.channel.player.hevcBlocked)
      function onCodec(value) {
        const next = Number(value)
        if (next === codec) return
        if (next === 1 && hevcOff) return
        setCodec(next)
        for (const c of cellsRef.current.list) {
          if (c.channel.player.roomId) {
            void c.channel.play(c.channel.player.roomId, c.channel.player.qn || 10000, next)
          } else {
            c.channel.player.codec = next
          }
        }
      }

      return h('div', {
        style: S.root,
        // ★ M12：给这一棵子树一个自己的标记，drop 时据此区分
        //   「宫格内排序」与「拖到对话页变小窗」（见 insideBiliPanel）
        'data-dsh-bili-live-panel': '',
      },
        // ── 工具栏：布局 / 新开一路 / 编码 / 登录 ──
        h('div', { style: S.toolbar },
          // 布局不再可选：显示当前排布，用户一眼知道"为什么是这样"
          cells.length > 1 && h('span', {
            style: { ...S.meta, flex: '0 0 auto' },
            title: '排布随窗口数量自动变化：2 路上下、3~6 路两列、7~9 路三列',
          }, m.cols + ' 列'),

          h('button', {
            style: { ...S.btnPrimary, height: 26 }, onClick: addCell,
            disabled: cells.length >= MAX_CELLS,
            title: cells.length >= MAX_CELLS ? '最多 9 路' : '再开一路，同时监控',
          }, '+ 新开一路'),
          h('span', { style: S.meta }, cells.length + '/' + MAX_CELLS),
          /**
           * 一键静音（用户 2026-12-06 指定的替换品）。
           *
           * 替代了原来的「全部出声 / 只听这路」两态按钮：那个按钮表达的是
           * "焦点决定听谁"，而实际需求只有"全都要 / 全都不要"。
           * 多路都静音后想单听某一路，用那一格自带的音量/静音即可。
           *
           * 只在多路时出现 —— 单路有自己的静音键，再给一个全局的只是噪音。
           * 两个状态都看得见（关掉之后必须能开回来，§1.4.1 的同一条教训）。
           */
          cells.length > 1 && h('button', {
            style: muteAll
              ? { ...S.btn, height: 26, padding: '0 8px', borderColor: 'var(--dsw-alias-state-error-primary)', color: 'var(--dsw-alias-state-error-primary)' }
              : { ...S.btn, height: 26, padding: '0 8px' },
            onClick: (e) => { e.stopPropagation(); toggleMuteAll() },
            'aria-pressed': muteAll ? 'true' : 'false',
            title: muteAll
              ? '所有路都已静音。点一下恢复各自的声音（每一路回到你自己设的音量）'
              : '一键静音：把开着的所有路全部静音，不动你的音量设置',
          }, muteAll ? '已静音 · 点此恢复' : '一键静音'),
          h('span', { style: { flex: '1 1 auto' } }),
          // 编码：统一对所有格子生效
          h('select', {
            style: { ...S.select, height: 26 }, value: String(codec), 'aria-label': '编码（所有格子统一）',
            title: '编码 —— 对所有格子统一生效',
            onChange: (e) => onCodec(e.target.value),
          },
            h('option', { value: '0' }, 'AVC'),
            h('option', { value: '1', disabled: hevcOff },
              hevcOff ? (hevcSupportedCache === false ? 'HEVC(不支持)' : 'HEVC(已失败)') : 'HEVC')),
          login.isLogin
            ? h('button', {
                style: { ...S.btn, height: 26, padding: '0 8px' },
                onClick: toggleFollowing,
                title: '我的关注：' + login.uname + '（点开看谁在播；退出请点下拉栏底部）',
              }, (login.uname ? login.uname.slice(0, 6) : '已登录') + ' ▾')
            : h('button', {
                style: { ...S.btnPrimary, height: 26, padding: '0 8px' },
                onClick: onLogin,
                title: '扫码登录后可看原画、发弹幕',
              }, '登录'),
        ),

        // ── 一键静音的说明条 ──
        // 多路同时没声音，必须有一句话解释，否则用户以为全坏了。
        muteAll && h('div', {
          style: {
            flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 6,
            padding: '2px 6px', borderRadius: 4, fontSize: 10, lineHeight: 1.35,
            background: 'var(--dsw-alias-bg-layer-2)',
            color: 'var(--dsw-alias-label-secondary)',
            border: '1px solid var(--dsw-alias-border-l1)',
          },
        },
          h('span', { style: { flex: '0 0 auto', color: 'var(--dsw-alias-state-error-primary)' } }, '静音'),
          h('span', { style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            '所有路已静音，音量设置没动；点工具栏「已静音 · 点此恢复」或任一格的喇叭即可出声'),
        ),

        // ── M5：关注主播下拉栏 ──
        login.isLogin && followingOpen && h('div', {
          style: {
            position: 'absolute', top: 32, right: 6, zIndex: 12,
            width: 300, maxHeight: '70%', overflowY: 'auto',
            padding: 10, borderRadius: 8,
            background: 'var(--dsw-alias-bg-layer-2)',
            border: '1px solid var(--dsw-alias-border-l2)',
            color: 'var(--dsw-alias-label-primary)',
            boxShadow: '0 6px 24px rgba(0,0,0,.35)',
          },
          onClick: (e) => { if (e && e.stopPropagation) e.stopPropagation() },
        },
          h('div', {
            style: {
              position: 'sticky', top: -10, zIndex: 1, background: 'var(--dsw-alias-bg-layer-2)',
              marginBottom: 8, paddingBottom: 6, borderBottom: '1px solid var(--dsw-alias-border-l1)',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              ...S.title,
            },
          },
            h('span', null, '我的关注'),
            h('span', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
              h('span', { style: S.meta }, following.total ? '共 ' + following.total + ' 位' : ''),
              // 退出必须在滚不到底的关注列表里也点得到（P1：别藏进滚动区）
              h('button', {
                style: { ...S.btn, height: 22, padding: '0 6px', fontSize: 11 },
                onClick: () => { setFollowingOpen(false); stopFollowPoll(); onLogout() },
              }, '退出'),
            ),
          ),
          followingError && h('div', { style: { ...S.err, marginBottom: 8 } }, followingError),
          followingLoading && !following.entries.length
            ? h('div', { style: S.meta }, '加载中…')
            : (() => {
                const groups = groupFollowings(following.entries, statuses)
                const section = (label, list, dotColor) => list.length === 0 ? null : h('div', { key: label, style: { marginBottom: 8 } },
                  h('div', { style: { ...S.meta, marginBottom: 4 } }, label + '（' + list.length + '）'),
                  list.map((entry) => {
                    const status = statuses[String(entry.mid)]
                    return h('div', {
                      key: String(entry.mid),
                      onClick: () => openFromFollowing(entry),
                      style: {
                        display: 'flex', alignItems: 'center', gap: 8, padding: '5px 6px',
                        borderRadius: 6, cursor: 'pointer',
                        background: 'var(--dsw-alias-bg-layer-1)',
                        marginBottom: 4,
                      },
                      title: status && status.title ? status.title : entry.uname,
                    },
                      h('span', {
                        style: {
                          width: 8, height: 8, borderRadius: '50%', flex: '0 0 auto',
                          background: dotColor,
                        },
                      }),
                      h('span', {
                        style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                      }, entry.uname),
                      h('span', { style: { ...S.meta, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                        status && status.title ? status.title : ''),
                    )
                  }),
                )
                const any = groups.live.length + groups.rotation.length + groups.offline.length
                if (!any) return h('div', { style: S.meta }, following.truncated ? '关注较多，仅显示前 500 位' : '还没有关注的主播')
                return [
                  section('正在直播', groups.live, 'var(--dsw-alias-state-error-primary)'),
                  section('轮播中', groups.rotation, 'var(--dsw-alias-state-warn-primary)'),
                  section('暂未直播', groups.offline, 'var(--dsw-alias-state-idle-primary)'),
                ]
              })(),
          h('div', { style: { borderTop: '1px solid var(--dsw-alias-border-l1)', marginTop: 8, paddingTop: 8, display: 'flex', justifyContent: 'center' } },
            h('button', {
              style: { ...S.btn, height: 24 },
              onClick: () => { void loadFollowing(true); void loadStatuses(true) },
            }, '刷新'),
          ),
        ),

        // ── 宫格 ──
        // 单路：全尺寸；多路：grid，行高按容器可用高度均分。
        // 用 flex:1 的容器 + grid 的 1fr 让高度自然分配，而不是写死像素。
        h('div', {
          // 拖拽经过容器本身时也要 preventDefault：否则落在两格之间的缝隙上松手，
          // 浏览器会当成"无效放置"直接取消，用户的拖动就白做了。
          onDragOver: (e) => { if (dragId) e.preventDefault() },
          onDrop: (e) => { if (dragId) { e.preventDefault(); endDrag() } },
          style: single
            ? { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }
            : {
                flex: '1 1 auto', minHeight: 0, overflow: 'hidden',
                display: 'grid',
                gridTemplateColumns: 'repeat(' + m.cols + ', minmax(0, 1fr))',
                gridTemplateRows: 'repeat(' + m.rows + ', minmax(0, 1fr))',
                gap: 6,
              },
        },
          cells.map((cell, index) => {
            return h(ChannelCell, {
              key: cell.id, cell, login,
              visible: visible,
              active: cell.id === activeId,
              onActivate: () => activateCell(cell.id),
              onClose: removeCell,
              onSendDanmaku: sendDanmaku,
              codec: codec,
              // 一键静音：所有路一起静音。走 muted，不动各自的 volume。
              ducked: muteAll,

              // ── M9 拖拽排序 + M12 拖成浮窗 ──
              // ★ 单路也照样给（用户 2026-12-08 要求单路有同一条拖动条）。
              //   单路时排序没有意义（只有一格），但拖动条本身是「拖到对话页」的入口，
              //   所以渲染不变、只是拖到格子上的排序成为无害的空操作。
              draggable: true,
              // 单路时不做排序高亮：没有第二格可落，划线只会让人以为放错了
              reorderable: cells.length > 1,
              dragging: dragId === cell.id,
              dropTarget: dropIndex === index && Boolean(dragId) && dragId !== cell.id,
              onDragStartCell: (id) => { setDragId(id); setDropIndex(index) },
              onDragOverCell: () => {
                if (!dragId) return
                setDropIndex(index)
              },
              onDropCell: (targetId) => {
                if (!dragId) return
                if (dragId !== targetId) {
                  const to = cellsRef.current.list.findIndex((c) => c.id === targetId)
                  if (to >= 0) reorderCell(dragId, to)
                }
                endDrag()
              },
              onDragEndCell: endDrag,
            })
          }),
        ),

        // 空态引导已经放进格子的遮罩里（见 ChannelCell 的 blocking 分支）——
        // 这里不再有绝对定位的浮层：它曾压住工具行和画质按钮（用户 2026-12-02 截图）。

        // ── M3：扫码登录对话框 ──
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

    const STATUS_TEXT = {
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
    }

    // 布局偏好已删除：排布由格数决定（见 autoCols）。
    // 旧键 dsh-bili-live.grid-cols 留在 localStorage 里也无害 —— 不再读它。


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
     * M4 返工后多路是同一个 tab 内的宫格，不再有"多个同名 tab"的问题，
     * 标题回到纯文本。保留 useTabInfoSafe 是为了以后 M5 Agent 工具
     * `openTab(KIND, { params: { roomId } })` 时能把房间号显示出来。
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
     *
     * M4 多路是在**同一个 tab 内**做宫格（不是每路一个 tab），所以这里
     * 的语义仍然是 M3 的"有没有本插件的 tab"，一个会话最多一个。
     */
    function hasOpenTab(right) {
      const source = right && right.openTabs
      if (!source || typeof source.getSnapshot !== 'function') return false
      const mounted = right.mounted && typeof right.mounted.getSnapshot === 'function'
        ? right.mounted.getSnapshot() : undefined
      // 没有当前会话时，openTabs 里全可能是旧布局残留，绝不能据此抑制自动打开
      if (mounted === undefined) return false
      return source.getSnapshot().some((row) => row.kind === KIND && row.sessionId === mounted)
    }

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
       * 互相推弹幕来钉"多路隔离"。宫格的增删逻辑抽成纯函数
       * （gridCells / gridMetrics），也能离线驱动。
       */
      __test__: {
        laneAvailable, danmakuColor, tickerEntry, DANMAKU, readEnabledPref, writeEnabledPref,
        createDanmaku, createChannel, navigationRoomId, hasOpenTab,
        gridMetrics, MAX_CELLS, autoCols, moveItem,
        // M5：关注列表分组 / 去重 / 满 9 格判定，纯函数，自检钉死
        groupFollowings, findCellByRoom, canOpenMore, FOLLOW_STATUS_TTL, FOLLOW_LIST_TTL,
        // M5.3：空播放器复用 + 直接起播
        findReusableCell, requestCellPlay,
        // M5.1：顶部栏在播头像 / M13：首页右上角同源入口
        pickLiveEntries, MAX_HEADER_AVATARS, HEADER_POLL_MS, HEADER_SLOT, HEADER_ENTRY_ID,
        HOME_FRAME_SLOT, HOME_ENTRY_ID,
        takePendingRooms, requestOpenRoom, hoverLiveGroups,
        // M7：壁纸层
        WALLPAPER_SLOT, WALLPAPER_ENTRY_ID, WALLPAPER_MIME, WALLPAPER_EVENT, requestWallpaper,
        // M12：拖到对话页的浮动小窗（自由位置，最多 9 个）
        FLOAT_SLOT, FLOAT_ENTRY_ID, FLOAT_MIME, FLOAT_MAX, FLOAT_SIZE,
        addFloatWindow, removeFloatWindow, moveFloatWindow, floatSnapshot, subscribeFloats,
        floatAudible,
        // 面板同步间隔（自检钉死）
        DIRECTOR_POLL_MS,
      },
      apply(ctx) {
        // ── 1. 注册 tab 类型 ──
        //
        // guide 条目是关键：没有它，用户关掉 tab 之后在 UI 里**没有任何入口**
        // 能把它叫回来（guide 页只列出注册了 guide 的类型）。
        // 宿主的 browser / files / terminal / plan 都注册了。
        //
        // M4 多路是在**同一个 tab 内**做宫格（最多 9 格），**不**加 `multiple: true`：
        // 加了会让每次 openTab 都开一个新 tab，和 guide 入口重复
        // （第一版 M4 就是这么做的，用户明确否决，返工 2026-12-02）。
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
              description: () => '打开 B 站直播间面板（面板内可同时开多路）',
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

        // ── 2b. 顶部栏入口：看直播 + 在播主播头像（M5.1）──
        // 宿主 `conversation.session.header.utilities` 是 list slot（会话标题栏右侧），
        // 注册字段是 `id` 不是 `key`（M4 教训第 1 条：写错不报错，但永远不出现）。
        ctx.effect(() => ctx.slots.inject(HEADER_SLOT, () =>
          ctx.slots.register(
            { name: HEADER_SLOT, id: HEADER_ENTRY_ID, order: 10 },
            makeLiveNowEntry(() => ctx.get('sidebarRight')))))

        // ── 2b-2. 首页右上角入口（M13）──
        // 首页没有 session header（ConversationSessionHeader 只在 sessionId 存在时渲染），
        // 所以同一个 LiveNowEntry 必须再挂一次到 hero frame 层。
        // `conversation.hero.frame` 是 HOC slot：用新的 id 加一层，不替换宿主 pixel-whale；
        // order 100 放在最外层，display:contents 保证不改变宿主布局。
        ctx.effect(() => ctx.slots.inject(HOME_FRAME_SLOT, () =>
          ctx.slots.register(
            { name: HOME_FRAME_SLOT, id: HOME_ENTRY_ID, order: 100 },
            makeHomeTopRightEntry(() => ctx.get('sidebarRight')))))

        // ── 2c. 壁纸层（M7）：拖头像到对话页 → 把这一路画在 UI 背后 ──
        //
        // 用 `shell.overlay`（frame-wide 浮层，位于每一列之上、滚动容器之外），
        // 再把层自己的 z-index 压到 -2，于是它落在**所有 UI 的背后**。
        // 这是与"页面里浮一个 div"的关键差别：浮层里放的是真背景层。
        //
        // 注册字段是 `id`（list slot），与顶部栏入口同一个坑（M4 教训第 1 条）。
        ctx.effect(() => ctx.slots.inject(WALLPAPER_SLOT, () =>
          ctx.slots.register(
            { name: WALLPAPER_SLOT, id: WALLPAPER_ENTRY_ID, order: 5 },
            makeWallpaperLayer(() => ctx.get('theme')))))

        // ── 2c-2. 浮动小窗层（M12）：拖格子到对话页 → 自由停靠的小播放窗 ──
        //
        // 与壁纸层同一个 slot、不同 id：壁纸压到 UI 背后（负 z-index + 挂 body），
        // 浮窗要浮在 UI 之上且可交互，两者不能混成一个注册。
        // 上限 9 个与宫格一致（用户 2026-12-08 明确"最多 9 个都能拖"）。
        ctx.effect(() => ctx.slots.inject(FLOAT_SLOT, () =>
          ctx.slots.register(
            { name: FLOAT_SLOT, id: FLOAT_ENTRY_ID, order: 6 },
            makeFloatLayer(() => ctx.get('theme')))))

        // ── 2d. 放下：对话内容区接受拖过来的头像 ──
        //
        // 拖放目标要挂在对话区域上，而不是整个 document：挂 document 会把
        // 宿主自己的附件拖放也接走（用户拖一个文件进输入框会变成"换背景"）。
        // 这里用一个覆盖对话区的透明接收层，只在拖动进行中才出现。
        ctx.effect(() => {
          const onDragOver = (event) => {
            // ★ M12：格子拖动条也能落到对话页 → 变成浮动小窗（要做的事不同）
            if (!draggingRoom && !draggingCell) return
            /**
             * ★ 但有一条必须排除：**在侧栏面板里松开** 是「格内排序」，
             *   不是「拖到对话页」。没有这一条，用户在宫格里拖一下顺序，
             *   窗口捕获阶段的 drop 也会顺手建一个浮窗（还带着同一个房间）。
             */
            if (draggingCell && insideBiliPanel(event.target)) return
            // 必须 preventDefault 才允许 drop（HTML5 拖放的硬规定）
            event.preventDefault()
            if (event.dataTransfer) {
              event.dataTransfer.dropEffect = draggingCell ? 'copy' : 'copy'
            }
          }
          const onDrop = (event) => {
            // 两条来源分开处理：拖头像 = 整页壁纸；拖格子 = 自由浮窗
            const cellPayload = draggingCell
            const roomPayload = draggingRoom
            if (!cellPayload && !roomPayload) return
            // 面板内的排序落点交给格子自己的 onDropCell，这里不抢
            if (cellPayload && insideBiliPanel(event.target)) {
              draggingCell = null
              return
            }
            event.preventDefault()
            const at = { x: event.clientX, y: event.clientY }
            draggingCell = null
            draggingRoom = null

            if (cellPayload) {
              let payload = cellPayload
              try {
                const raw = event.dataTransfer && event.dataTransfer.getData(FLOAT_MIME)
                if (raw) payload = JSON.parse(raw)
              } catch { /* 用 draggingCell 兜底 */ }
              // 落点居中在指针处：小窗不该只有左上角贴着鼠标
              const win = addFloatWindow(payload, {
                x: at.x - FLOAT_SIZE.w / 2,
                y: at.y - 18,
              })
              if (!win) {
                // 满 9 个或没有房间号：明确告诉用户，而不是静默失败
                console.warn('[dsh-bili-live] 浮动小窗没加成（已满 ' + FLOAT_MAX + ' 个，或这一格还没开播）')
              }
              return
            }

            let payload = roomPayload
            try {
              const raw = event.dataTransfer && event.dataTransfer.getData(WALLPAPER_MIME)
              if (raw) payload = JSON.parse(raw)
            } catch { /* 用 draggingRoom 兜底 */ }
            if (payload && payload.roomId) requestWallpaper(payload)
          }
          window.addEventListener('dragover', onDragOver, true)
          window.addEventListener('drop', onDrop, true)
          return () => {
            window.removeEventListener('dragover', onDragOver, true)
            window.removeEventListener('drop', onDrop, true)
          }
        })

        // ── 3. 记住"用户主动关掉了"，避免之后每次加载又抢回来 ──
        ctx.effect(() => {
          const right = ctx.get('sidebarRight')
          if (!right || typeof right.registerCloseHandler !== 'function') return () => {}
          // 宿主对同一 kind 只接受一个处理器，重复注册会直接抛错。
          // Cordis 因 inject 依赖变化而 reload 时，旧 fiber 的 effect 可能
          // 尚未完全清理；用 try/catch 兜住，别让一个已经存在的处理器把
          // 整个插件 fiber 拖进 FAILED（那会连带 slot 注册一起消失）。
          try {
            return right.registerCloseHandler(KIND, () => { markClosed() })
          } catch (e) {
            console.warn('[dsh-bili-live] registerCloseHandler 已存在，跳过：' + (e && e.message))
            return () => {}
          }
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