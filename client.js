/**
 * dsh-bili-live · Client half — M0
 *
 * 目标：验证动态插件能否拿到 sidebarRightTabs / sidebarRight，
 * 并让面板出现在右侧、可浮动、可停靠。
 *
 * 若服务不可达，面板会显示诊断信息而不是静默失败。
 */
window.__ModuleLoader__.load({
  id: 'dsh-bili-live',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // 这几个值决定面板的行为，放在模块级便于诊断
    const TAB_ID = 'dsh-bili-live'
    const KIND = 'bili-live'

    function useService(ctx, name) {
      const [state] = React.useState(() => {
        try {
          const v = ctx.get(name)
          return { value: v, error: v ? null : '未找到服务' }
        } catch (e) {
          return { value: null, error: String(e?.message || e) }
        }
      })
      return state
    }

    /** 面板主体 —— M0 只做诊断与占位，M1 接入播放器。 */
    function PlayerBody(props) {
      const ctx = React.useContext(CtxHolder)
      const tabsSvc = useService(ctx, 'sidebarRightTabs')
      const rightSvc = useService(ctx, 'sidebarRight')

      const [log, setLog] = React.useState([])
      const [roomInput, setRoomInput] = React.useState('6')
      const [roomInfo, setRoomInfo] = React.useState(null)
      const [busy, setBusy] = React.useState(false)

      const push = (m) => setLog((l) => [...l.slice(-19), m])

      React.useEffect(() => {
        push('[M0] tabs 服务: ' + (tabsSvc.value ? '可达' : '不可达 — ' + tabsSvc.error))
        push('[M0] right 服务: ' + (rightSvc.value ? '可达' : '不可达 — ' + rightSvc.error))
        if (tabsSvc.value) {
          try {
            const kinds = tabsSvc.value.entries?.().map((d) => d.kind) ?? []
            push('[M0] 已注册 kinds: ' + (kinds.join(', ') || '(空)'))
          } catch (e) {
            push('[M0] entries() 失败: ' + String(e?.message || e))
          }
        }
      }, [tabsSvc.value, rightSvc.value])

      async function checkRoom() {
        setBusy(true)
        try {
          const r = await host.call('room.info', { roomId: roomInput })
          setRoomInfo(r)
          push(r.ok ? '[room] ' + r.room.title + ' qn在线=' + r.room.online : '[room] 失败: ' + r.error)
        } catch (e) {
          push('[room] 异常: ' + String(e?.message || e))
        } finally {
          setBusy(false)
        }
      }

      function doFloat() {
        const svc = rightSvc.value
        if (!svc) return push('[float] sidebarRight 不可达')
        try {
          const active = svc.active?.()
          if (!active) return push('[float] 没有活动 tab')
          svc.float(active.id)
          push('[float] 已请求浮动 tab=' + active.id)
        } catch (e) {
          push('[float] 失败: ' + String(e?.message || e))
        }
      }

      return h('div', { style: styles.root },
        h('div', { style: styles.header }, 'B站直播 · M0 诊断'),
        h('div', { style: styles.row },
          h('input', {
            style: styles.input,
            value: roomInput,
            onChange: (e) => setRoomInput(e.target.value),
            placeholder: '房间号',
          }),
          h('button', { style: styles.btn, onClick: checkRoom, disabled: busy },
            busy ? '查询中…' : '查房间'),
          h('button', { style: styles.btn, onClick: doFloat }, '浮动'),
        ),
        roomInfo && roomInfo.ok && h('div', { style: styles.card },
          h('div', { style: styles.title }, roomInfo.room.title),
          h('div', { style: styles.meta },
            '房间 ' + roomInfo.room.roomId + ' · ' +
            (roomInfo.room.live ? '直播中' : '未开播') + ' · 人气 ' + roomInfo.room.online),
        ),
        roomInfo && !roomInfo.ok && h('div', { style: styles.err }, '错误：' + roomInfo.error),
        h('div', { style: styles.logBox },
          log.map((line, i) => h('div', { key: i, style: styles.logLine }, line))),
      )
    }

    function TitleChip() {
      return h('span', null, 'B站直播')
    }

    // 用 Context 把 client ctx 传给组件（apply 的 ctx 不等于组件的 props）
    const CtxHolder = React.createContext(null)

    const styles = {
      root: {
        display: 'flex', flexDirection: 'column', gap: 8,
        padding: 12, height: '100%', boxSizing: 'border-box',
        font: '12px/1.5 system-ui, sans-serif',
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      header: { fontWeight: 600, fontSize: 13 },
      row: { display: 'flex', gap: 6 },
      input: {
        flex: 1, minWidth: 0, padding: '4px 8px', borderRadius: 4,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
      },
      btn: {
        padding: '4px 10px', borderRadius: 4, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
      },
      card: {
        padding: 8, borderRadius: 6,
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      title: { fontWeight: 600, marginBottom: 4 },
      meta: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 },
      err: { color: 'var(--dsw-alias-state-error-primary)' },
      logBox: {
        flex: 1, overflow: 'auto', fontFamily: 'ui-monospace, monospace',
        fontSize: 10, color: 'var(--dsw-alias-label-secondary)',
        borderTop: '1px solid var(--dsw-alias-border-l1)', paddingTop: 6,
      },
      logLine: { whiteSpace: 'pre-wrap', wordBreak: 'break-all' },
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const diag = []

        // ── 诊断：服务可达性 ──
        try {
          const tabs = ctx.get('sidebarRightTabs')
          diag.push('tabs=' + (tabs ? 'ok' : 'nil'))
        } catch (e) {
          diag.push('tabs=throw:' + e.message)
        }
        try {
          const right = ctx.get('sidebarRight')
          diag.push('right=' + (right ? 'ok' : 'nil'))
        } catch (e) {
          diag.push('right=throw:' + e.message)
        }
        console.log('[dsh-bili-live] 服务探测: ' + diag.join(' | '))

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
        }

        // ── 2. 注册 body 与标题 ──
        // CtxHolder 需要能被组件读到，这里把 ctx 包一层传下去
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register(
            { name: 'sidebar.right.pane.tab', key: TAB_ID },
            (props) => h(CtxHolder.Provider, { value: ctx }, h(PlayerBody, props)))))

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () =>
          ctx.slots.register(
            { name: 'sidebar.right.pane.tab.title', key: TAB_ID },
            TitleChip)))

        // ── 3. 打开面板 ──
        // 延迟一拍，等 seats 就绪
        const timer = setTimeout(() => {
          const right = ctx.get('sidebarRight')
          if (!right) {
            console.warn('[dsh-bili-live] sidebarRight 不可达，无法自动打开')
            return
          }
          try {
            right.openTab(KIND)
            console.log('[dsh-bili-live] 已打开 tab kind=' + KIND)
          } catch (e) {
            console.error('[dsh-bili-live] openTab 失败: ' + e.message)
          }
        }, 300)
        ctx.effect(() => () => clearTimeout(timer))
      },
    }
  },
})
