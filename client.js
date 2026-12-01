/**
 * dsh-bili-live · Client half — M0
 *
 * M0 目标：让面板出现在右侧，并把服务可达性暴露出来。
 *
 * 注意（M0 实测修正）：
 *   installed bundle 的 client 半**没有** host.call，
 *   但 fetch / setTimeout 等浏览器能力完整可用。
 *   故 Client ↔ Host 走 fetch('/bili-live-api/...')。
 */
window.__ModuleLoader__.load({
  id: 'dsh-bili-live',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TAB_ID = 'dsh-bili-live'
    const KIND = 'bili-live'
    const API = '/bili-live-api'

    // ── 样式：全部用宿主主题 token，跟随明暗切换 ──
    const S = {
      root: {
        display: 'flex', flexDirection: 'column', gap: 8,
        padding: 12, height: '100%', boxSizing: 'border-box',
        font: '12px/1.5 system-ui, -apple-system, sans-serif',
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      header: { fontWeight: 600, fontSize: 13 },
      row: { display: 'flex', gap: 6 },
      input: {
        flex: 1, minWidth: 0, padding: '5px 8px', borderRadius: 4,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      btn: {
        padding: '5px 12px', borderRadius: 4, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      card: {
        padding: 8, borderRadius: 6,
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      title: { fontWeight: 600, marginBottom: 4, wordBreak: 'break-word' },
      meta: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 },
      err: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 },
      logBox: {
        flex: 1, overflow: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, monospace',
        fontSize: 10, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)',
        borderTop: '1px solid var(--dsw-alias-border-l1)', paddingTop: 6,
      },
    }

    // client ctx 通过 Context 传给组件（apply 的 ctx 不在组件 props 里）
    const CtxHolder = React.createContext(null)

    function PlayerBody() {
      const ctx = React.useContext(CtxHolder)
      const [log, setLog] = React.useState([])
      const [roomInput, setRoomInput] = React.useState('6')
      const [room, setRoom] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const mounted = React.useRef(0)

      const push = React.useCallback((m) => {
        setLog((l) => [...l.slice(-24), m])
      }, [])

      // 记录挂载次数，验证 keepMounted 是否生效
      React.useEffect(() => {
        mounted.current += 1
        push('[M0] body mounted (' + mounted.current + ')')
        return () => push('[M0] body unmounted')
      }, [push])

      // 服务探测
      React.useEffect(() => {
        if (!ctx) return
        for (const name of ['sidebarRightTabs', 'sidebarRight', 'slots']) {
          try {
            const v = ctx.get(name)
            push('[svc] ' + name + ' = ' + (v ? 'ok' : 'nil'))
          } catch (e) {
            push('[svc] ' + name + ' throw: ' + (e && e.message))
          }
        }
      }, [ctx, push])

      async function checkRoom() {
        setBusy(true)
        push('[api] GET ' + API + '/room?roomId=' + roomInput)
        try {
          const res = await fetch(API + '/room?roomId=' + encodeURIComponent(roomInput))
          const body = await res.json()
          setRoom(body)
          push(body.ok
            ? '[api] ok · ' + body.room.title
            : '[api] fail · ' + body.error)
        } catch (e) {
          setRoom({ ok: false, error: String((e && e.message) || e) })
          push('[api] throw: ' + (e && e.message))
        } finally {
          setBusy(false)
        }
      }

      function doFloat() {
        const svc = ctx && ctx.get('sidebarRight')
        if (!svc) return push('[float] sidebarRight 不可达')
        try {
          const active = svc.active()
          if (!active) return push('[float] 没有活动 tab')
          svc.float(active.id)
          push('[float] 已请求浮动 tabId=' + active.id)
        } catch (e) {
          push('[float] 失败: ' + (e && e.message))
        }
      }

      return h('div', { style: S.root },
        h('div', { style: S.header }, 'B站直播 · M0 诊断'),

        h('div', { style: S.row },
          h('input', {
            style: S.input,
            value: roomInput,
            onChange: (e) => setRoomInput(e.target.value),
            placeholder: '房间号',
            onKeyDown: (e) => { if (e.key === 'Enter') checkRoom() },
          }),
          h('button', { style: S.btn, onClick: checkRoom, disabled: busy },
            busy ? '查询中…' : '查房间'),
          h('button', { style: S.btn, onClick: doFloat }, '浮动')),

        room && room.ok && h('div', { style: S.card },
          h('div', { style: S.title }, room.room.title),
          h('div', { style: S.meta },
            '房间 ' + room.room.roomId +
            ' · ' + (room.room.live ? '直播中' : '未开播') +
            ' · 人气 ' + room.room.online +
            (room.room.area ? ' · ' + room.room.area : ''))),

        room && !room.ok && h('div', { style: S.err }, '错误：' + room.error),

        h('div', { style: S.logBox },
          log.map((line, i) => h('div', { key: i }, line))),
      )
    }

    function TitleChip() {
      return h('span', null, 'B站直播')
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // ── 服务探测（打日志便于开发者看 console）──
        const diag = []
        for (const name of ['sidebarRightTabs', 'sidebarRight']) {
          try {
            diag.push(name + '=' + (ctx.get(name) ? 'ok' : 'nil'))
          } catch (e) {
            diag.push(name + '=throw')
          }
        }
        console.log('[dsh-bili-live] 服务: ' + diag.join(' | '))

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

        // ── 2. 注册 body 与标题 ──
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register(
            { name: 'sidebar.right.pane.tab', key: TAB_ID },
            () => h(CtxHolder.Provider, { value: ctx }, h(PlayerBody)))))

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () =>
          ctx.slots.register(
            { name: 'sidebar.right.pane.tab.title', key: TAB_ID },
            TitleChip)))

        // ── 3. 自动打开（延迟等 seats 就绪）──
        ctx.effect(() => {
          const t = setTimeout(() => {
            const right = ctx.get('sidebarRight')
            if (!right) {
              console.warn('[dsh-bili-live] sidebarRight 不可达，无法自动打开')
              return
            }
            try {
              right.openTab(KIND)
              console.log('[dsh-bili-live] openTab ok, kind=' + KIND)
            } catch (e) {
              console.error('[dsh-bili-live] openTab 失败: ' + (e && e.message))
            }
          }, 500)
          return () => clearTimeout(t)
        })
      },
    }
  },
})
