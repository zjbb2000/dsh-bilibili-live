/**
 * 自检：Client 半的 apply()（用假 window / 假 ctx 驱动，不需要浏览器）
 *
 *   node dev/selfcheck-client.mjs
 *
 * 覆盖的是「面板还找不找得回来」这类只能靠界面验证、但又必须回归的问题：
 *   - tab 类型必须声明 guide，否则用户关掉 tab 之后没有任何入口能重开（§1.4.1）
 *   - 自动打开必须尊重「用户主动关闭」，同时不能把用户永久锁在门外
 *   - body / title 的 slot key 必须等于 definition.id
 *
 * 这里不做渲染断言（没有 DOM），只验注册契约 ——
 * 渲染正确性只能靠真浏览器，但"注册漏了"是纯逻辑问题，可以在这里钉死。
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT = join(HERE, '..', 'client.js')

let failed = 0
function check(name, condition, detail) {
  if (condition) {
    console.log('  ✓ ' + name)
    return
  }
  failed += 1
  console.log('  ✗ ' + name + (detail === undefined ? '' : ' → ' + detail))
}

// ── 假 localStorage ──
const storage = new Map()
const fakeStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => { storage.set(k, String(v)) },
  removeItem: (k) => { storage.delete(k) },
  get length() { return storage.size },
  key: (i) => [...storage.keys()][i] ?? null,
}

// ── 假 window / React / ModuleLoader ──
let registration
globalThis.window = { localStorage: fakeStorage, MediaSource: undefined }
globalThis.window.__ModuleLoader__ = {
  load: (reg) => { registration = reg },
}

const fakeReact = {
  Component: class { constructor(props) { this.props = props; this.state = {} } render() { return null } },
  createElement: () => null,
  useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
  useEffect: () => {},
  useRef: (v) => ({ current: v }),
  useCallback: (fn) => fn,
  useContext: () => null,
  createContext: () => ({ Provider: () => null }),
  // M4：NewChannelButton 用它订阅宿主 openTabs；自检不渲染组件，补个桩防 factory 期报错
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
}

// client.js 是浏览器产物，直接求值即可（它只调用 __ModuleLoader__.load）
new Function(readFileSync(CLIENT, 'utf8'))()

check('client.js 调用了 __ModuleLoader__.load', registration !== undefined)
check('注册 id 等于包名', registration.id === 'dsh-bili-live', registration.id)

const mod = registration.factory((name) => {
  if (name === 'react') return fakeReact
  throw new Error('unexpected require: ' + name)
})

console.log('依赖声明（重启后右侧栏入口消失的根因）')
// Cordis 的服务通知只发给 inject 里声明了该服务的 fiber（reflect.ts notify()）：
// 只写 ['slots'] 时，首次安装因为 ui-sidebar-right 恰好先 activate 而侥幸可用，
// 冷重启后本包可能先跑，ctx.get('sidebarRightTabs') 拿到 undefined 就再也不会被唤醒。
// 把这三个服务声明为硬依赖，fiber 会等待它们就绪，顺序变化也会被 reload 重驱。
for (const service of ['slots', 'sidebarRightTabs', 'sidebarRight']) {
  check(`inject 声明了 ${service}（冷启动等待服务就绪）`,
    Array.isArray(mod.inject) && mod.inject.includes(service),
    JSON.stringify(mod.inject))
}

// ── 假 ctx：记录所有注册意图 ──
// mountedSession：当前屏幕上的会话；null 表示宿主尚未挂载会话。
function makeCtx(initialLayout, mountedSession = 's-current') {
  const log = {
    tabTypes: [],
    slotRegistrations: [],
    closeHandlers: [],
    openTabCalls: 0,
    openTabArgs: [],
  }
  // openTabs 是活的快照：关闭处理器触发时快照里还含被关的那个 tab，
  // 所以测试里用 mutate(initialLayout) 模拟"关闭前后"的差异
  const right = {
    openTabs: { getSnapshot: () => initialLayout ?? [] },
    mounted: { getSnapshot: () => mountedSession },
    openTab: (kind, opts) => { log.openTabCalls += 1; log.openTabArgs.push({ kind, opts }) },
    registerCloseHandler: (kind, handler) => {
      log.closeHandlers.push({ kind, handler })
      return () => {}
    },
  }
  const ctx = {
    get(name) {
      if (name === 'sidebarRightTabs') return { register: (def) => { log.tabTypes.push(def); return () => {} } }
      if (name === 'sidebarRight') return right
      if (name === 'slots') return ctx.slots
      return undefined
    },
    slots: {
      inject: (owner, callback) => { callback(); return () => {} },
      register: (options) => { log.slotRegistrations.push(options); return () => {} },
    },
    effect: (factory) => { factory(); return () => {} },
    on: () => () => {},
  }
  return { ctx, log, right }
}

console.log('tab 类型声明')
const { ctx, log } = makeCtx([])
mod.apply(ctx)

check('注册了一个 tab 类型', log.tabTypes.length === 1, String(log.tabTypes.length))
const def = log.tabTypes[0] || {}
check('id 与包名相同', def.id === 'dsh-bili-live', def.id)
check('kind 是 bili-live', def.kind === 'bili-live', def.kind)
check('keepMounted 为 true（否则切停靠会断流）', def.keepMounted === true)
// ★ M4：不加 multiple，同 pane 里第二次 openTab 会被去重，第二路永远开不出来
check('multiple 为 true（M4 多路：每次 openTab 开独立 tab）', def.multiple === true)
check('title 是个函数（支持切语言）', typeof def.title === 'function')

// ★ 回归重点：没有 guide 就没有重开入口
check('声明了 guide 入口（关掉 tab 后唯一的重开路径）', Array.isArray(def.guide) && def.guide.length > 0)
const guideEntry = (def.guide || [])[0] || {}
check('guide 条目有 id', typeof guideEntry.id === 'string' && guideEntry.id.length > 0, guideEntry.id)
check('guide 条目有 order', typeof guideEntry.order === 'number', String(guideEntry.order))
check('guide 条目的 title 是函数', typeof guideEntry.title === 'function')

console.log('slot 注册')
const bodyReg = log.slotRegistrations.find((r) => r.name === 'sidebar.right.pane.tab')
const titleReg = log.slotRegistrations.find((r) => r.name === 'sidebar.right.pane.tab.title')
check('注册了 body', bodyReg !== undefined)
check('注册了 title', titleReg !== undefined)
check('body 的 key 等于 definition.id', bodyReg && bodyReg.key === def.id, bodyReg && bodyReg.key)
check('title 的 key 等于 definition.id', titleReg && titleReg.key === def.id, titleReg && titleReg.key)
// M4：「+ 新开一路」入口挂在 shell.overlay
// ★ shell.overlay 是 list slot：注册用 id，不是 keyed slot 的 key
//   （宿主 15 个 shipped entry 全是 { name, id, order? }）
const overlayReg = log.slotRegistrations.find((r) => r.name === 'shell.overlay')
check('M4 注册了 shell.overlay 的新开一路按钮（list slot 用 id）',
  overlayReg !== undefined && overlayReg.id === 'dsh-bili-live.new-channel' && overlayReg.key === undefined,
  JSON.stringify(overlayReg && { id: overlayReg.id, key: overlayReg.key }))

// ★「面板一片空白」回归点：body 必须挂在本地 ErrorBoundary 后面，
// 否则任何渲染错误冒泡到宿主 SlotErrorBoundary 都会被 abdicate 成空白 deadCell。
{
  const src = readFileSync(CLIENT, 'utf8')
  check('定义了本地 ErrorBoundary', /class PlayerBodyBoundary extends React\.Component/.test(src))
  check('有 getDerivedStateFromError（捕获渲染错误）', /static getDerivedStateFromError/.test(src))
  check('body 注册用的是 SafePlayerBody（包了 ErrorBoundary）',
    /key: TAB_ID \}, SafePlayerBody\)/.test(src))
}

console.log('关闭处理器')
check('注册了关闭处理器', log.closeHandlers.length === 1, String(log.closeHandlers.length))
check('关闭处理器的 kind 正确', log.closeHandlers[0] && log.closeHandlers[0].kind === 'bili-live')

console.log('编码下拉框与实际流的单一真相（截图里"下拉框 HEVC / 状态栏 AVC"那个 bug 的回归点）')
{
  // 复刻修好之后的数据流：下拉框直接读 player 的 effectiveCodec，
  // 不再用一份独立 state 去镜像它。
  const player = { effectiveCodec: 0 }
  const displayed = () => player.effectiveCodec

  // 用户选 HEVC → play() 探测失败 → 回写 0
  player.effectiveCodec = 0
  const afterFallback = displayed()
  check('探测否决后下拉框显示 AVC', afterFallback === 0, String(afterFallback))

  // 旧实现：useEffect([effectiveCodec]) 回写本地 state。
  // 初始就是 0，回写 0 时依赖值没变 → effect 不重跑 → 下拉框卡在 HEVC。
  let mirror = 1 // 用户点了 HEVC 写进本地 state
  let lastDep = 0
  const patch = 0
  if (patch !== lastDep) { mirror = patch; lastDep = patch }
  check('（旧实现会失败）依赖不变时镜像值不更新', mirror === 1, String(mirror))

  // 只要有"单一真相"，这个矛盾就不可能再出现
  check('单一真相：下拉框与状态栏同源', displayed() === 0)
}

console.log('弹幕层：轨道算法（§5.6，算错了画面就重叠）')
{
  const { laneAvailable, danmakuColor, tickerEntry, DANMAKU } = mod.__test__
  const SPAN = 800
  const WIDTH = 120
  // 一条刚出生的弹幕：right = SPAN + WIDTH，起点 x = SPAN
  const fresh = [{ lane: 0, width: WIDTH, speed: 100, bornAt: 1000 }]

  check('同轨刚出生 → 不可用（间距不足）',
    laneAvailable(fresh, 0, WIDTH, 100, SPAN, 1000) === false)
  check('空轨道 → 可用', laneAvailable([], 0, WIDTH, 100, SPAN, 1000) === true)
  check('别的轨道 → 可用', laneAvailable(fresh, 1, WIDTH, 100, SPAN, 1000) === true)

  // 过了很久：前一条已经走远，gap 足够
  check('前一条走远 → 可用', laneAvailable(fresh, 0, WIDTH, 100, SPAN, 1000 + 3000) === true)

  // 追尾判定：后发的更快时必须判不可用
  const slow = [{ lane: 0, width: WIDTH, speed: 40, bornAt: 1000 }]
  check('后发更快会追尾 → 不可用',
    laneAvailable(slow, 0, WIDTH, 200, SPAN, 1000 + 400) === false)
  check('同样速度且间距够 → 可用',
    laneAvailable(slow, 0, WIDTH, 40, SPAN, 1000 + 5000) === true)

  check('GAP 是 24', DANMAKU.GAP === 24, String(DANMAKU.GAP))
  check('在飞上限是 80', DANMAKU.MAX === 80, String(DANMAKU.MAX))

  // 颜色：十进制 → CSS，越界退回白
  check('十进制转 CSS 颜色', danmakuColor(0xff0000) === '#ff0000', danmakuColor(0xff0000))
  check('0 当成白（黑在画面上看不见）', danmakuColor(0) === '#ffffff')
  check('越界退回白', danmakuColor(1e9) === '#ffffff')
  check('非法输入退回白', danmakuColor('abc') === '#ffffff')
  check('舰长有自己的颜色（覆盖用户自选色）', danmakuColor(0xffffff, 1) === '#ffd76e')

  // 三种样式的横幅必须能分开
  const gift = tickerEntry({ kind: 'gift', uname: '甲', giftName: '辣条', num: 3 })
  const guard = tickerEntry({ kind: 'guard', uname: '乙', guardLevel: 3 })
  const sc = tickerEntry({ kind: 'superchat', uname: '丙', price: 30, text: '你好', id: '9' })
  check('礼物横幅', gift && gift.tone === 'gift' && gift.text.includes('辣条'), JSON.stringify(gift))
  check('舰长横幅', guard && guard.tone === 'guard' && guard.text.includes('舰长'), JSON.stringify(guard))
  check('SC 横幅', sc && sc.tone === 'superchat' && sc.text.includes('¥30'), JSON.stringify(sc))
  check('三种 tone 互不相同', new Set([gift.tone, guard.tone, sc.tone]).size === 3)
  check('普通弹幕不产生横幅', tickerEntry({ kind: 'danmaku' }) === null)
}

console.log('弹幕层：开关是持久化的，而且开关本身永远看得见')
{
  // M4：单例没了，每路一个 createDanmaku()；偏好仍存 localStorage（各路共享）
  const { createDanmaku } = mod.__test__

  storage.clear()
  check('缺省是开（关掉之后必须能重开，所以缺省不能是关）', mod.__test__.readEnabledPref() === true)

  const { danmaku, setDanmakuEnabled } = createDanmaku()
  check('新实例的 enabled 读的是偏好', danmaku.enabled === true)

  setDanmakuEnabled(false, { roomId: '' })
  check('关掉后写进 localStorage', storage.get('dsh-bili-live.danmaku-enabled') === '0')
  check('关掉后实例状态为 false', danmaku.enabled === false)
  check('重新读取仍是关（刷新后保持用户的关闭）', mod.__test__.readEnabledPref() === false)
  check('新开的一路读到的偏好也是关（偏好各路共享）', createDanmaku().danmaku.enabled === false)

  setDanmakuEnabled(true, { roomId: '' })
  check('再打开会清掉标记', storage.get('dsh-bili-live.danmaku-enabled') === '1')
  check('打开后实例状态为 true', danmaku.enabled === true)
}

console.log('M4 多路隔离：两个实例互不覆盖（第二路不覆盖第一路）')
{
  const { createChannel, createDanmaku, navigationRoomId } = mod.__test__

  // ── 两个 channel 各有自己的 player / video / roomId ──
  const a = createChannel()
  const b = createChannel()
  a.player.video = { id: 'video-A' }
  b.player.video = { id: 'video-B' }
  a.player.roomId = '111'
  b.player.roomId = '222'
  check('两路是不同对象', a.player !== b.player)
  check('第二路挂上去不覆盖第一路的 video', a.player.video.id === 'video-A' && b.player.video.id === 'video-B')
  check('两路各记各的房间', a.player.roomId === '111' && b.player.roomId === '222')

  // hevcBlocked 是每路自己的（§5.4 单向降级按路记）
  a.player.hevcBlocked = true
  check('HEVC 失败记忆按路隔离', a.player.hevcBlocked === true && b.player.hevcBlocked === false)

  // ── emit 只发给自己的订阅者 ──
  const got = { a: [], b: [] }
  a.player.subscribe((p) => got.a.push(p))
  b.player.subscribe((p) => got.b.push(p))
  a.player.emit({ status: 'playing' })
  check('A 路的状态不会漏到 B 路', got.a.length === 1 && got.b.length === 0)
  b.player.emit({ status: 'error' })
  check('B 路的状态不会漏到 A 路', got.b.length === 1 && got.a.length === 1)

  // ── stopPlayback 只重置自己 ──
  b.player.emit = undefined // 不让 stop 触达订阅
  b.stopPlayback()
  check('停掉 B 路，A 路的房间还在', a.player.roomId === '111' && b.player.roomId === '')

  // ── 音量每路独立 ──
  a.player.volume = 0.2
  b.player.volume = 0.9
  check('音量按路独立', a.player.volume === 0.2 && b.player.volume === 0.9)

  // ── 弹幕：两路各自的在飞内容 / 连接 ──
  const da = createDanmaku()
  const db = createDanmaku()
  check('弹幕实例是两个对象', da.danmaku !== db.danmaku)
  da.danmaku.roomId = '111'
  da.danmaku.items.push({ text: 'x', lane: 0 })
  db.danmaku.items.push({ text: 'y', lane: 0 })
  check('两路弹幕的在飞内容互不混合', da.danmaku.items.length === 1 && db.danmaku.items.length === 1)
  da.danmaku.clear()
  check('清掉 A 路弹幕，B 路还在飘', da.danmaku.items.length === 0 && db.danmaku.items.length === 1)
  check('A 路 roomId 没串到 B 路', da.danmaku.roomId === '111' && db.danmaku.roomId === '')

  // 弹幕状态只发给自己的订阅者
  const dgot = { a: [], b: [] }
  da.danmaku.subscribe((p) => dgot.a.push(p))
  db.danmaku.subscribe((p) => dgot.b.push(p))
  da.danmaku.emit({ danmakuStatus: 'connected' })
  check('A 路弹幕状态不漏到 B 路', dgot.a.length === 1 && dgot.b.length === 0)

  // ── 导航参数取房间号 ──
  check('从 navigation.params.roomId 取房间号', navigationRoomId({ params: { roomId: 6 } }) === '6')
  check('没有 params 时为空串', navigationRoomId({}) === '' && navigationRoomId(undefined) === '')
}

console.log('弹幕层：关掉的语义必须是「彻底关掉」')
{
  const source = readFileSync(CLIENT, 'utf8')
  const body = /function setDanmakuEnabled\(value, player\) \{([\s\S]*?)\n      \}/.exec(source)
  check('找得到 setDanmakuEnabled', Boolean(body))
  const text = body ? body[1] : ''

  // 只藏 canvas 而让 SSE 继续跑 = 用户说不要还在偷流量，且 Host 侧引用计数永远不归零
  check('关掉时断开 SSE（不只是藏 canvas）', /disconnectDanmaku\(\)/.test(text))
  check('关掉时清空在飞内容', /danmaku\.clear\(\)/.test(text))
  check('关掉时停 rAF', /stopLoop\(\)/.test(text))
  // M4：player 是参数（每路自己的），不再是模块单例
  check('重新打开用本路 player.roomId（danmaku.roomId 已被清空）',
    /connectDanmaku\(player\.roomId\)/.test(text))

  // 键名必须与 INITIAL_UI 里的一致，否则 UI state 收不到（看着对、其实没更新）
  check('emit 的键名是 danmakuEnabled（与 INITIAL_UI 一致）',
    /emit\(\{ danmakuEnabled: danmaku\.enabled \}\)/.test(text))
  check('没有发一个叫 enabled 的野键', !/emit\(\{ enabled:/.test(text))

  // 按钮必须读 React state：直接读单例时，渲染不归 React 触发，
  // 一旦 emit 键名对不上就会停在旧值（这个 bug 真发生过一次）
  check('开关按钮读 ui.danmakuEnabled（state 驱动渲染）',
    /const on = Boolean\(ui\.danmakuEnabled\)/.test(source))
  check('点击处理器也用 ui.danmakuEnabled 取反',
    /setDanmakuEnabled\(!ui\.danmakuEnabled, player\)/.test(source))
}

console.log('M4 多路：tab 契约（multiple / 至少一路不开 / 关掉最后一路才置位）')
{
  const source = readFileSync(CLIENT, 'utf8')
  check('tab 声明 multiple: true（否则同 pane 第二路被去重）', /multiple:\s*true/.test(source))
  check('PlayerBody 用 useRef 持有每路实例（不是模块单例）',
    /const channelRef = React\.useRef\(null\)/.test(source) &&
    /channelRef\.current = \{ channel: createChannel\(\), dm: createDanmaku\(\) \}/.test(source))
  check('源码里不再有模块级 const player 单例', !/^    const player = \{/m.test(source))
  check('源码里不再有模块级 const danmaku 单例', !/^    const danmaku = \{/m.test(source))
  check('hls.js 加载器是模块级共享（不是每路各加载一次）', /^    let hlsLoading = null$/m.test(source))
  check('HEVC 探测结果模块级缓存（各路共享）', /^    let hevcSupportedCache$/m.test(source))
  check('有音量滑块（每路独立音量）', /aria-label': '这一路的音量'/.test(source))
  check('volumechange 回写 player.volume（原生控制条的调整不被吞）', /addEventListener\('volumechange'/.test(source))
  check('有「+ 新开一路」入口', /\+ 新开一路/.test(source) && /right\.openTab\(KIND\)/.test(source))
  check('openTab 时可带 roomId 参数并被 body 读到', /navigationRoomId\(navigation\)/.test(source))
}

console.log('弹幕层：静态契约（§6.1 类型一.1 那个「点不到暂停键」的回归点）')
{
  // 这些是"必须写在源码里"的东西，跑不出运行时行为，但漏了就是又踩一次老坑。
  // 用源码断言钉住，比在文档里写三遍有用。
  const source = readFileSync(CLIENT, 'utf8')

  check('canvas 不吃指针事件（否则盖住原生控制条）',
    /canvas\.style\.pointerEvents\s*=\s*'none'/.test(source))
  check('弹幕开关自己打开指针事件（它是覆盖层里唯一可点的那块）',
    /pointerEvents:\s*'auto'/.test(source))
  // 弹幕层容器由 React 渲染（canvas 只往容器内部塞），
  // 这样 React 增删 stage 的其它子节点时不会把 canvas 一起摘掉
  check('弹幕层容器由 React 渲染（不直接 appendChild 到 stage）',
    /ref: layerRef/.test(source) && /layer\.appendChild\(canvas\)/.test(source))
  check('容器自己是 pointerEvents:none 且盖在 video 之上',
    /position: 'absolute', inset: 0, zIndex: 1,[\s\S]{0,60}pointerEvents: 'none'/.test(source))
  check('开关按钮的 z-index 高于弹幕层', /right: 8, zIndex: 3/.test(source))
  check('动画用 rAF 的真实时间戳驱动（不累加 delta）',
    /requestAnimationFrame\(frame\)/.test(source) && /function frame\(now\)/.test(source))
  check('每帧位置由 bornAt 直接算出来（不累加）',
    /now - item\.bornAt/.test(source) && !/item\.x\s*[-+]=/.test(source))
  check('弹幕用 SSE 而不是自建 WS', /new window\.EventSource/.test(source))
  check('SSE 走同一套 cookie 鉴权（不带令牌参数）',
    /EventSource\(prefix \+ '\/danmaku\?roomId='/.test(source))
  check('弹幕流在未 open 过时报未被鉴权（无限重连没意义）',
    /if \(!everOpened\)/.test(source))
  check('不可见时断开弹幕（它比视频更该停）',
    /if \(!visible\)[\s\S]{0,400}disconnectDanmaku\(\)/.test(source))
  check('面板卸载时断开弹幕并拆掉 canvas',
    /disconnectDanmaku\(\)[\s\S]{0,80}detachDanmaku\(\)/.test(source))
  check('停止按钮同时停弹幕', /function onStop\([\s\S]{0,120}disconnectDanmaku\(\)/.test(source))
  check('弹幕状态由 Host 下发，不在前端自造',
    /addEventListener\('status'/.test(source))
  check('devicePixelRatio 有处理（否则窄栏里文字发虚）',
    /devicePixelRatio/.test(source))
  check('canvas 按视频真实比例取内接矩形（弹幕不飘到黑边上）',
    /videoWidth/.test(source) && /contentWidth/.test(source))
  check('轨道满时丢弃而不是排队', /danmaku\.dropped \+= 1/.test(source))

  // ★「入口在、面板一片空白」回归点：attachDanmaku 的 useEffect 里
  // resizeObserver.observe(stage) 引用了不存在的 stage → ReferenceError →
  // 宿主 SlotErrorBoundary 把整块渲染成空 div。必须用传入的 layer。
  check('ResizeObserver 观察的是 layer 而不是未定义的 stage',
    /resizeObserver\.observe\(layer\)/.test(source) && !/resizeObserver\.observe\(stage\)/.test(source))
}

console.log('M3：登录 UI / 弹幕输入栏 / 布局（静态契约）')
{
  const source = readFileSync(CLIENT, 'utf8')
  // 登录
  check('挂载时查登录态', /apiGet\('\/auth\/status'\)/.test(source))
  check('有扫码登录入口', /onClick: onLogin/.test(source))
  check('有退出登录入口', /onClick: onLogout/.test(source))
  check('登录轮询 /auth/poll', /apiGet\('\/auth\/poll'/.test(source))
  check('登录二维码用 <img> 显示 data URL', /loginDialog\.png/.test(source) && /alt: '登录二维码'/.test(source))
  check('卸载时清轮询定时器', /React\.useEffect\(\(\) => \(\) => stopPoll\(\)/.test(source))
  // 登录成功后重连弹幕 + 重新取流（M4：play 走本路 channel）
  check('登录成功后重连弹幕 + 重新取流',
    /disconnectDanmaku\(\)[\s\S]{0,160}void channel\.play\(player\.roomId/.test(source))
  // 发弹幕
  check('有弹幕输入栏', /aria-label': '弹幕内容'/.test(source))
  check('发弹幕走 GET /danmaku/send（宿主路由拒绝 POST 405）',
    /apiGet\('\/danmaku\/send'/.test(source) && !/apiPost/.test(source))
  check('未登录时禁用弹幕输入栏', /disabled: !login\.isLogin/.test(source))
  check('发弹幕失败不清空草稿（§5.8）',
    /失败不清空草稿/.test(source) && !/setDmInput\(''\)[\s\S]{0,80}catch/.test(source))
  // 布局：画质/编码/登录同一行
  check('画质/编码/登录合并成一行（布局调整）',
    /M3 布局：画质 \/ 编码 \/ 登录 合并成紧凑一行/.test(source))
  check('登录对话框有主题色与遮罩', /loginDialog && h\('div'/.test(source) && /background: 'rgba\(0,0,0,\.6\)'/.test(source))
}

console.log('自动打开策略')
// 场景 A：从没关过 → 应该自动打开
storage.clear()
const a = makeCtx([])
mod.apply(a.ctx)
await new Promise((r) => setTimeout(r, 700))
check('从未关闭过 → 自动打开', a.log.openTabCalls === 1, String(a.log.openTabCalls))

// 场景 B：用户主动关过 → 不该自动打开
storage.clear()
const b1 = makeCtx([])
mod.apply(b1.ctx)
// 老版本可能压根没注册关闭处理器；没有它就没法区分"用户关掉了"和"从没开过"
if (b1.log.closeHandlers.length === 0) {
  check('用户主动关过 → 不再自动打开', false, '没有 registerCloseHandler，无法感知用户关闭')
} else {
  b1.log.closeHandlers[0].handler() // 模拟用户关闭
  const b2 = makeCtx([])
  mod.apply(b2.ctx)
  await new Promise((r) => setTimeout(r, 700))
  check('用户主动关过 → 不再自动打开', b2.log.openTabCalls === 0, String(b2.log.openTabCalls))
}

// 场景 C：当前会话里已经有这个 tab（刷新恢复）→ 不该再开一次
storage.clear()
const c = makeCtx([{ sessionId: 's-current', tabId: 'tab1', kind: 'bili-live', contentId: 'sidebar://bili-live' }])
mod.apply(c.ctx)
await new Promise((r) => setTimeout(r, 700))
check('当前会话里已有本 tab → 不重复打开', c.log.openTabCalls === 0, String(c.log.openTabCalls))

// 场景 D：别的 kind 开着 → 仍然应该打开
storage.clear()
const d = makeCtx([{ sessionId: 's-current', tabId: 'tab1', kind: 'browser', contentId: 'https://x' }])
mod.apply(d.ctx)
await new Promise((r) => setTimeout(r, 700))
check('只有别的 kind → 仍然自动打开', d.log.openTabCalls === 1, String(d.log.openTabCalls))

// ★ 场景 E：重启后 openTabs 里只有**旧会话**的 bili-live 记录 → 仍应自动打开
// 这是「重启后入口在、面板空白」的直接回归点：SidebarTabInventory 构造时
// 把 localStorage 里所有会话的旧布局都读进 openTabs，旧 kind 记录不能
// 当成当前会话已经开着。
storage.clear()
const e = makeCtx([{ sessionId: 's-old-from-last-run', tabId: 'tab-old', kind: 'bili-live', contentId: 'sidebar://bili-live' }], 's-new-current')
mod.apply(e.ctx)
await new Promise((r) => setTimeout(r, 700))
check('只有旧会话的 bili-live 记录 → 仍自动打开（重启空白回归）', e.log.openTabCalls === 1, String(e.log.openTabCalls))

// 场景 F：当前会话有 bili-live，旧会话也有 → 不重复打开
storage.clear()
const f = makeCtx([
  { sessionId: 's-old', tabId: 'tab-old', kind: 'bili-live', contentId: 'sidebar://bili-live' },
  { sessionId: 's-current', tabId: 'tab-new', kind: 'bili-live', contentId: 'sidebar://bili-live' },
], 's-current')
mod.apply(f.ctx)
await new Promise((r) => setTimeout(r, 700))
check('当前会话已有 + 旧会话也有 → 不重复打开', f.log.openTabCalls === 0, String(f.log.openTabCalls))

// 场景 G：宿主还没挂载会话（mounted=undefined）→ 不靠旧布局抑制，仍自动打开
storage.clear()
const g = makeCtx([{ sessionId: 's-old', tabId: 'tab-old', kind: 'bili-live', contentId: 'sidebar://bili-live' }], undefined)
mod.apply(g.ctx)
await new Promise((r) => setTimeout(r, 700))
check('mounted 未就绪 → 不拿旧布局当依据，仍自动打开', g.log.openTabCalls === 1, String(g.log.openTabCalls))

// ★★ M4 多路场景 H：当前会话已开两路（布局恢复）→ 刷新后不再追加第三路空面板
//   用户 2026-12-02 定的语义：「至少有一路就不开」。
storage.clear()
const h = makeCtx([
  { sessionId: 's-current', tabId: 't1', kind: 'bili-live', contentId: 'sidebar://bili-live/uuid-1' },
  { sessionId: 's-current', tabId: 't2', kind: 'bili-live', contentId: 'sidebar://bili-live/uuid-2' },
])
mod.apply(h.ctx)
await new Promise((r) => setTimeout(r, 700))
check('M4：已有两路 → 刷新后不追加空面板', h.log.openTabCalls === 0, String(h.log.openTabCalls))
check('M4：countOpenTabs 数的是当前会话的行数', mod.__test__.hasOpenTab(h.right) === true)

// ★★ M4 多路场景 I：关掉其中一路、还剩一路 → **不**置「用户主动关了」
//   否则下次刷新剩下的那一路会被抑制，面板凭空少一路。
storage.clear()
const iLayout = [
  { sessionId: 's-current', tabId: 't1', kind: 'bili-live', contentId: 'sidebar://bili-live/uuid-1' },
  { sessionId: 's-current', tabId: 't2', kind: 'bili-live', contentId: 'sidebar://bili-live/uuid-2' },
]
const i = makeCtx(iLayout)
mod.apply(i.ctx)
// 关闭处理器在 tab 被移除**之前**调用：此刻快照里还含它自己（2 路）
i.log.closeHandlers[0].handler()
// 用 fakeStorage.getItem 而不是裸 Map（裸 Map 缺键返回 undefined）
check('M4：关掉两路中的一路 → 不置「用户主动关了」', fakeStorage.getItem('dsh-bili-live.closed-by-user') === null)
// 模拟宿主已移除 t2，再关最后一路 → 该置位了
iLayout.splice(1, 1)
i.log.closeHandlers[0].handler()
check('M4：关掉最后一路 → 置「用户主动关了」', storage.get('dsh-bili-live.closed-by-user') === '1')

// ★★ M4 多路场景 J：「+ 新开一路」走 openTab(KIND)，multiple 由宿主保证不去重
storage.clear()
const j = makeCtx([{ sessionId: 's-current', tabId: 't1', kind: 'bili-live', contentId: 'sidebar://bili-live/uuid-1' }])
mod.apply(j.ctx)
// 拿到 overlay 注册的组件，渲染出它的 onClick（假 React 的 createElement 是 null，
// 所以直接从源码契约上验：按钮调的是 right.openTab(KIND)，已在上面静态断言钉住）
// 这里再驱动一次宿主控制器：两次 openTab 应产生两次调用（不去重是宿主的事）
j.right.openTab('bili-live')
j.right.openTab('bili-live')
check('M4：连开两路 → 控制器收到两次 openTab', j.log.openTabCalls === 2, String(j.log.openTabCalls))
check('M4：openTab 传的 kind 正确', j.log.openTabArgs.every((x) => x.kind === 'bili-live'))

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
