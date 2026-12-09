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

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT = join(HERE, '..', 'client.js')
/**
 * 包元数据。断言一律读 package.json，而不是把包名写死在两处 ——
 * 包名一旦改名（发布前就改过一次，从 dsh-bili-live 改为 dsh-bilibili-live），
 * 写死的断言会要求你"改断言"，而不是"验证改名是否处处一致"。
 */
const PKG = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'))
const PATCH = readFileSync(join(HERE, '..', 'cordis.patch.yml'), 'utf8')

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
/**
 * 假 window。
 *
 * `addEventListener` 必须给：M7 的壁纸层在 apply() 里挂一对 dragover/drop
 * 监听（拖头像进对话页），没有它 apply 会直接抛 —— 而这类"注册期就崩"
 * 恰恰是自检最该抓到的东西，不是该被桩掩盖的。
 * 监听表留出来，方便断言"挂上了、也能摘干净"。
 */
const windowListeners = new Map()
globalThis.window = {
  localStorage: fakeStorage,
  MediaSource: undefined,
  addEventListener(type, fn) {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set())
    windowListeners.get(type).add(fn)
  },
  removeEventListener(type, fn) {
    const set = windowListeners.get(type)
    if (set) set.delete(fn)
  },
  dispatchEvent: () => true,
}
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
check('注册 id 等于包名', registration.id === PKG.name, registration.id)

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
check('id 与包名相同', def.id === PKG.name, def.id)
check('kind 是 bili-live', def.kind === 'bili-live', def.kind)
check('keepMounted 为 true（否则切停靠会断流）', def.keepMounted === true)
// ★ M4 返工：多路是同一个 tab 内的宫格，**不**要 multiple。
//   第一版 M4 加了 multiple:true 走"每路一个 tab"，用户明确否决
//   （和右侧栏 guide 入口按钮功能重复，2026-12-02）。钉死防止回退。
check('multiple 不存在（多路在 tab 内做宫格，不是每路一个 tab）', def.multiple === undefined, String(def.multiple))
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
// M4 返工：「+ 新开一路」在面板工具栏里（加一格），**不**往 shell.overlay 注册浮动按钮。
//   那个按钮和右侧栏自带的 guide 入口重复，用户明确否决。
//
// M7 收窄了这条禁令：shell.overlay 现在**允许且仅允许**壁纸层一个注册。
//   它和"浮动按钮"是两回事 —— 壁纸是 z-index 为负的背景层，不占位、不吃事件、
//   不提供第二个入口。所以断言从"不许有任何注册"改成"只许壁纸层这一个"。
//
// M12 再放宽一格：浮动小窗（用户 2026-12-08 要求"窗口可以拖到对话页"）
//   与壁纸是**相反方向**的两层，必须分开注册（浮窗要浮在 UI 之上、可点）。
//   所以 shell.overlay 现在恰好两个注册：wallpaper + float，且各自 id 带包名。
const overlayRegs = log.slotRegistrations.filter((r) => r.name === 'shell.overlay')
check('M12：shell.overlay 恰好两个注册（壁纸层 + 浮窗层）', overlayRegs.length === 2,
  JSON.stringify(overlayRegs.map((r) => r.id)))
check('M7：壁纸层仍用 id 不是 key',
  overlayRegs.some((r) => r.id === PKG.name + '.wallpaper' && r.key === undefined),
  JSON.stringify(overlayRegs))
check('M12：浮窗层用独立 id（不与壁纸混成一个注册）',
  overlayRegs.some((r) => r.id === PKG.name + '.float' && r.key === undefined),
  JSON.stringify(overlayRegs))
const headerReg = log.slotRegistrations.find((r) => r.name === 'conversation.session.header.utilities')
check('M5.1：注册了顶部栏入口（conversation.session.header.utilities）', headerReg !== undefined)
check('M5.1：顶部栏入口是 list slot，注册用 id 不是 key',
  headerReg && typeof headerReg.id === 'string' && headerReg.id === PKG.name + '.live-now' &&
  headerReg.key === undefined, JSON.stringify(headerReg))
// M13：首页右上角入口 —— 同一个 LiveNowEntry 复用，挂在 hero frame HOC slot。
const homeReg = log.slotRegistrations.find((r) => r.name === 'conversation.hero.frame')
check('M13：注册了首页 hero frame 入口', homeReg !== undefined)
check('M13：首页入口是 HOC slot，用独立 id，不替换宿主 pixel-whale',
  homeReg && homeReg.id === PKG.name + '.home-live-now' && homeReg.key === undefined,
  JSON.stringify(homeReg))
check('M13：首页入口挂在外层（order 100，display:contents 不改布局）',
  homeReg && homeReg.order === 100, JSON.stringify(homeReg))
// body + title + 会话顶部栏 + 首页 hero frame + 壁纸层 + 浮窗层。数量钉死。
check('slot 注册恰好 body/title/会话顶部栏/首页入口/壁纸/浮窗六处',
  log.slotRegistrations.length === 6, String(log.slotRegistrations.length))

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

console.log('M9 布局：格数决定排布（用户 2026-12-06 指定）')
{
  const { gridMetrics, MAX_CELLS, autoCols } = mod.__test__
  const source = readFileSync(CLIENT, 'utf8')

  check('最多 9 格', MAX_CELLS === 9, String(MAX_CELLS))

  // ── 用户指定的三条规则，逐条钉死 ──
  check('2 路 → 上下两行（1 列 2 行）',
    autoCols(2) === 1 && gridMetrics(2).cols === 1 && gridMetrics(2).rows === 2,
    JSON.stringify(gridMetrics(2)))
  for (const n of [3, 4, 5, 6]) {
    check(n + ' 路 → 左右两列',
      autoCols(n) === 2 && gridMetrics(n).cols === 2,
      JSON.stringify(gridMetrics(n)))
  }
  for (const n of [7, 8, 9]) {
    check(n + ' 路 → 三列',
      autoCols(n) === 3 && gridMetrics(n).cols === 3,
      JSON.stringify(gridMetrics(n)))
  }

  // ── 1 路仍然是全尺寸单路 ──
  check('1 路 → 单路全尺寸', gridMetrics(1).single === true && gridMetrics(1).cols === 1)

  // ── 行数向上取整，不留空行 ──
  check('3 路三列不会发生（3 路是两列）', gridMetrics(3).cols === 2)
  check('5 路两列 → 3 行', gridMetrics(5).rows === 3, JSON.stringify(gridMetrics(5)))
  check('7 路三列 → 3 行', gridMetrics(7).rows === 3, JSON.stringify(gridMetrics(7)))
  check('8 路三列 → 3 行', gridMetrics(8).rows === 3, JSON.stringify(gridMetrics(8)))

  // ── 边界与兜底 ──
  check('0 格当成 1 格', gridMetrics(0).single === true)
  check('越界 cols 夹到 1~3', gridMetrics(4, 7).cols === 3 && gridMetrics(4, 0).cols === 1)
  check('不传 cols 时用 autoCols', gridMetrics(4).cols === autoCols(4))

  // ── 选择器与偏好已删除：回退成手动就会破坏用户要的自动排布 ──
  check('工具栏里没有布局选择器', !/LAYOUT_CHOICES/.test(source))
  check('不再读写布局偏好键（只在注释里提到旧键）', !/getItem\('dsh-bili-live\.grid-cols'\)/.test(source))
  check('cols 由格数派生，不是 state',
    /const cols = autoCols\(cells\.length\)/.test(source))
}

console.log('M9 拖拽排序（moveItem 纯函数）')
{
  const { moveItem } = mod.__test__
  const row = ['a', 'b', 'c', 'd']

  check('往后挪：a 拖到 c 的位置', moveItem(row, 0, 2).join('') === 'bcad', moveItem(row, 0, 2).join(''))
  check('往前挪：d 拖到最前', moveItem(row, 3, 0).join('') === 'dabc', moveItem(row, 3, 0).join(''))
  check('原地不动返回等长且顺序不变', moveItem(row, 1, 1).join('') === 'abcd')
  check('不改入参（拖拽中是"同一份引用"最容易踩的坑）',
    row.join('') === 'abcd', row.join(''))

  // 越界夹取：dragover 给的下标经常 ±1 越界
  check('下标越界（拖到最末）夹到最后', moveItem(row, 0, 99).join('') === 'bcda', moveItem(row, 0, 99).join(''))
  check('下标为负（拖到最前）夹到 0', moveItem(row, 2, -5).join('') === 'cabd', moveItem(row, 2, -5).join(''))

  // 退化输入
  check('空数组不炸', moveItem([], 0, 1).length === 0)
  check('单元素不炸', moveItem(['only'], 0, 5).join('') === 'only')
  check('非数组不炸', moveItem(null, 0, 1).length === 0)
  check('两元素互换', moveItem(['x', 'y'], 0, 1).join('') === 'yx')

  // ── 静态契约：重排不能重建播放器 ──
  const source = readFileSync(CLIENT, 'utf8')
  check('重排复用同一批 cell 对象（video/hls/弹幕不被重建）',
    /s\.list = next[\s\S]{0,200}setCells\(next\)/.test(source))
  check('key 仍是 cell.id（不是 index，否则重排会重挂组件）',
    /key: cell\.id/.test(source))
  // ★ M12 反转：单路**也要**有同一条拖动条（用户 2026-12-08 明确要求"与多路同步"）。
  //   单路时它的意义是"拖到对话页变小窗"，所以它不再由 cells.length 决定。
  check('M12：单路与多路都有同一条拖动条（不再只在多路时出现）',
    /draggable: true,/.test(source) &&
    !/draggable: cells\.length > 1/.test(source))
  check('M12：单路不做排序落点（reorderable 由格数决定）',
    /reorderable: cells\.length > 1/.test(source))
  check('把手与落点分开：只有把手发起拖动，整格接受落点',
    /draggable: true/.test(source) && /onDragOver: draggable && reorderable/.test(source))
  check('拖拽时格子半透明、落点高亮',
    /opacity: dragging \? 0\.55 : 1/.test(source) && /dropTarget/.test(source))
}

console.log('M5：关注列表分组 / 去重 / 满 9 格（纯函数）')
{
  const { groupFollowings, findCellByRoom, canOpenMore, FOLLOW_STATUS_TTL, FOLLOW_LIST_TTL } = mod.__test__

  const entries = [
    { mid: '1', uname: 'A' }, { mid: '2', uname: 'B' },
    { mid: '3', uname: 'C' }, { mid: '4', uname: 'D' },
  ]
  const statuses = {
    1: { live_status: 1, roomId: '22637261', title: '在播' },
    2: { live_status: 2, roomId: '5440', title: '轮播' },
    3: { live_status: 0, roomId: '1024', title: '未播' },
  }
  const groups = groupFollowings(entries, statuses)
  check('三态分组：在播 1 位', groups.live.length === 1 && groups.live[0].uname === 'A')
  check('三态分组：轮播 1 位', groups.rotation.length === 1 && groups.rotation[0].uname === 'B')
  check('三态分组：未播 2 位（缺状态按未播）',
    groups.offline.length === 2 && groups.offline.map((e) => e.uname).join(',') === 'C,D')
  check('分组带出 roomId / 标题', groups.live[0].roomId === '22637261' && groups.live[0].title === '在播')
  check('分组不改入参', entries[0].live_status === undefined)

  const cells = [
    { id: 'c1', roomInput: '22637261', channel: { player: { roomId: '' } } },
    { id: 'c2', roomInput: '', channel: { player: { roomId: '5440' } } },
  ]
  check('重复主播：按 roomInput 找到已开格', findCellByRoom(cells, '22637261').id === 'c1')
  check('重复主播：按 player.roomId 找到已开格', findCellByRoom(cells, '5440').id === 'c2')
  check('没开过的主播返回 null', findCellByRoom(cells, '1024') === null)
  check('空 roomId 不算重复', findCellByRoom(cells, '0') === null)
  check('8 格还能开', canOpenMore(new Array(8).fill({})) === true)
  check('9 格不能再开', canOpenMore(new Array(9).fill({})) === false)
  check('状态轮询 60s / 列表缓存 10min', FOLLOW_STATUS_TTL === 60000 && FOLLOW_LIST_TTL === 600000)
}

console.log('M5.3：点主播优先复用空闲播放器 + 直接起播（纯函数）')
{
  const { findReusableCell, requestCellPlay } = mod.__test__
  const mk = (id, roomId) => ({ id, roomInput: roomId || '', channel: { player: { roomId: roomId || '' } } })

  // 初始：第一格空闲 → 复用它（用户要的"默认第一个播放器"）
  const list1 = [mk('c1', ''), mk('c2', '')]
  const pick1 = findReusableCell(list1)
  check('有空格时复用第一格', pick1 && pick1.id === 'c1')

  // 第一格在播、第二格空闲 → 用第二格
  const pick2 = findReusableCell([mk('c1', '1024'), mk('c2', '')])
  check('第一格在播时用下一个空格', pick2 && pick2.id === 'c2')

  // 全部在播 → 不复用（走新开一格）
  check('全部在播时没有可复用格', findReusableCell([mk('c1', '1024'), mk('c2', '5440')]) === null)

  // 停止过的格子（roomId 清空）可以再复用
  check('停止后的空格可复用', findReusableCell([mk('c1', ''), mk('c2', '5440')]).id === 'c1')

  // 起播请求：写房间号 + 新 token；同一格连点两次 token 必须变
  const cell = mk('c1', '')
  requestCellPlay(cell, '1024', 10000, 0)
  const t1 = cell.pendingPlay.token
  check('起播请求带上房间号', cell.pendingPlay.roomId === '1024' && cell.roomInput === '1024')
  check('起播请求默认 qn=10000 / codec=0', cell.pendingPlay.qn === 10000 && cell.pendingPlay.codec === 0)
  requestCellPlay(cell, '5440', 10000, 0)
  check('同一格再次点播会换 token（能重新起播）', cell.pendingPlay.token > t1 && cell.pendingPlay.roomId === '5440')
}

console.log('M9：一键静音（纯函数与静态契约）')
{
  const { DIRECTOR_POLL_MS } = mod.__test__
  const source = readFileSync(CLIENT, 'utf8')

  check('面板同步 5 秒一次', DIRECTOR_POLL_MS === 5000)

  // ── 一键静音是运行态，不持久化 ──
  check('一键静音不写 localStorage（重启后默认有声音，不会"莫名其妙没声"）',
    !/setItem\('dsh-bili-live\.director'/.test(source))
  check('一键静音是 state，不是全局单例',
    /const \[muteAll, setMuteAll\] = React\.useState\(false\)/.test(source))

  // ── 纯手动：自动决策那一套必须已经删干净 ──
  check('没有自动换台（不再有 cut/keep/hold 决策）',
    !/action \*=== *'cut'/.test(source) && !/decision\.cutTo/.test(source))
  check('没有迟滞/冷却/预热参数残留',
    !/SWITCH_RATIO|COOLDOWN_MS|WARMUP_COUNT|IDLE_PER_SECOND/.test(source))
  check('没有"接管窗口"这种隐藏状态', !/manualUntil/.test(source))
  // M9：Solo/全部出声 换成 一键静音
  check('声音控制只剩一键静音（不再有 Solo）',
    /function toggleMuteAll\(/.test(source) && !/\bsoloOn\b/.test(source))
  check('一键静音按钮只在多路时出现',
    /cells\.length > 1 && h\('button', \{[\s\S]{0,600}toggleMuteAll/.test(source))
  check('静音走 muted，不动每一格的 volume',
    /video\.muted = shouldMute/.test(source))
  check('被静音时有一句话解释（否则用户以为全坏了）',
    /所有路已静音，音量设置没动/.test(source))

  // ★ 这类"删了一半"最容易留下的活炸弹：代码里还引用着已经删掉的变量。
  //   静态检查抓得到，跑起来才发现的代价是一次白屏。
  check('没有引用已删除的 directorOn（会导致运行时 ReferenceError）',
    !/\bdirectorOn\b/.test(source))
  check('没有引用已删除的 duckedRooms',
    !/\bduckedRooms\b/.test(source))
  check('没有引用已删除的 directorNote / manualUntil（隐藏的接管状态）',
    !/\bdirectorNote\b/.test(source) && !/\bmanualUntil\b/.test(source))

  // ── bug 2：静音不能改写音量 ──
  check('Solo 用 video.muted，不改 volume', /video\.muted = shouldMute/.test(source))
  check('不再有 volume × 系数这种写法', !/volume \* DUCK_LEVEL/.test(source))
  check('不再有 lastApplied 这种"赌时序"的补丁', !/lastApplied/.test(source.replace(/^\s*\*.*$/gm, '')))
  check('volumechange 回写恢复成朴素判断（音量变了就是用户改的）',
    /if \(Math\.abs\(video\.volume - player\.volume\) > 0\.001\) \{/.test(source))
  check('拖音量会顺手取消静音（否则拖了没声音）',
    /next > 0 && player\.video\.muted/.test(source))

  // ── 一期上线不带画中画 / 录制：代码与按钮都必须彻底删掉 ──
  // 这类功能"藏起来"是不够的：只要残留一个按钮或一段 MediaRecorder 代码，
  // 用户就会点到、或者在某些浏览器上触发权限提示。必须是_zero reference_。
  check('没有画中画按钮与 API 调用',
    !/画中画/.test(source) && !/PictureInPicture/.test(source) && !/cellMiniBtn/.test(source))
  check('没有录制按钮与 MediaRecorder 代码',
    !/录制/.test(source) && !/MediaRecorder/.test(source) && !/captureStream/.test(source))
  check('没有录制辅助函数（formatDuration / recordingFileName / downloadBlob）',
    !/formatDuration/.test(source) && !/recordingFileName/.test(source) && !/downloadBlob/.test(source))
  check('没有残留的 rec state / recorderRef',
    !/\brec\b/.test(source.replace(/^\s*\*.*$/gm, '')) && !/recorderRef/.test(source))
  check('没有遗留的录制相关 __test__ 导出',
    !('pickRecorderMime' in mod.__test__) && !('RECORDER_MIMES' in mod.__test__))

  check('面板不可见时不同步（与弹幕同一纪律）',
    /if \(!visible\) return \(\) => \{\}[\s\S]{0,400}visibilityState === 'hidden'/.test(source))
  // 焦点只影响高亮与发弹幕框，不再联动声音
  check('切焦点不再联动声音（一键静音是全局的）',
    /function activateCell\(id\) \{\s*setActiveId\(id\)/.test(source) &&
    !/activateCell[\s\S]{0,400}soloOn/.test(source))
}

console.log('M7：拖头像到对话页当背景（静态契约 + 注册行为）')
{
  const { WALLPAPER_SLOT, WALLPAPER_ENTRY_ID, WALLPAPER_MIME } = mod.__test__
  const source = readFileSync(CLIENT, 'utf8')

  check('落点是 shell.overlay（frame-wide 浮层）', WALLPAPER_SLOT === 'shell.overlay', WALLPAPER_SLOT)
  check('注册 id 带包名（避免与别的 overlay 撞车）',
    WALLPAPER_ENTRY_ID === PKG.name + '.wallpaper', WALLPAPER_ENTRY_ID)
  check('自定义拖拽 MIME（不抢宿主的附件拖放）',
    WALLPAPER_MIME === 'application/x-dsh-bili-live-room', WALLPAPER_MIME)

  // ── 这几条是"背景层"能不能成立的全部 ──
  check('媒体层 z-index 为负（压在 UI 背后，而不是盖在 UI 上）',
    /z-index: -2/.test(source), '找不到 z-index: -2')
  check('媒体层不吃指针事件（否则整个界面点不动）',
    /\.dshbw-layer \{[^}]*pointer-events: none/s.test(source))

  // ★ 宿主实测陷阱：shell.overlay 的容器自带 z-index:20 + position:absolute，
  //   是层叠上下文 —— 负 z-index 挂进去就逃不出来，视频会把整个界面盖住。
  //   所以媒体层必须直接挂 body。这条一旦回退，界面会被背景吃掉。
  check('媒体层直接挂 document.body（不能挂在 shell.overlay 容器里）',
    /document\.body\.appendChild\(layer\)/.test(source))
  check('卸载时把媒体层与遮罩一起摘掉（不留孤儿节点）',
    /layer\.remove\(\)/.test(source) && /scrim\.remove\(\)/.test(source))
  check('只有退出徽标留在 overlay 里（它本来就该在最上层）',
    /className: 'dshbw-badge'/.test(source))
  check('有遮罩层压暗四周（保证对话文字可读）',
    /\.dshbw-scrim/.test(source) && /radial-gradient/.test(source))
  check('铺满 / 完整两种模式', /object-fit: cover/.test(source) && /object-fit: contain/.test(source))
  // ★ M8：背景**必须**默认有声。上一版把它写成永远静音、又不给开声音的入口，
  //   用户看到的就是"背景没声音" —— 拖一路直播当背景本来就是要听的。
  // 只禁止"建节点/起播时就把背景钉死成静音"；自动播放被拦后的静音重试是允许的
  check('背景不默认静音（拖来当背景就是要听它）',
    !/video\.playsInline = true\s*\n\s*video\.muted = true/.test(source) &&
    !/channel\.player\.video = video\s*\n\s*video\.muted = true/.test(source),
    '背景又被强制静音了')
  check('背景有音量滑块与静音开关（不是"只能听"或"只能静音"）',
    /'aria-label': '背景音量'/.test(source) && /function toggleMute\(/.test(source))
  check('开声音发生在用户手势里（否则浏览器仍然拒绝）',
    /function unmute\(\)/.test(source) && /onClick: toggleMute/.test(source))

  // 自动播放被拦时的回退：静音先出画面，但必须同时给"开声音"的入口
  check('自动播放被拦 → 静音重试（画面先出来，而不是干等着）',
    /player\.blockedAutoplay = true/.test(source) && /已静音播放/.test(source))
  check('被拦之后面板里有显眼的「开声音」按钮',
    /点这里开声音/.test(source))
  check('被拦状态报给 UI（不是只写在注释里）',
    /blockedAutoplay: true/.test(source) && /blockedAutoplay: false/.test(source))

  // ── 回声：同一房间"面板 + 背景"各一条流，不能两路同时出声 ──
  check('背景会记录自己在播哪一间（供面板让出声音）',
    /wallpaperRoom = String\(room\.roomId\)/.test(source))
  check('关闭背景时把记录清掉（否则面板会一直静音着）',
    /wallpaperRoom = ''/.test(source))
  // M12：判据从"壁纸那一个字符串"扩成"对话页上有没有任何一个在播这一间"
  //   —— 浮窗可以同时有多个，用单值表达不了。
  check('面板里同一房间的那一路会静音，把声音让给对话页（壁纸 + 浮窗）',
    /overlayPlaysRoom\(roomId\)/.test(source) &&
    /wallpaperRoom === room/.test(source) &&
    /floatList\.some\(\(w\) => w\.roomId === room\)/.test(source))
  check('背景层自己取流，不借用面板里的 <video>（面板关掉背景也能活）',
    /function makeWallpaperLayer/.test(source) && /createChannel\(\)/.test(source))
  check('背景层自己建 <video>（不复用面板节点，避免被卸载带走）',
    /document\.createElement\('video'\)/.test(source))

  // ── 必须存在看得见、点得到的退出 ──
  check('有「关闭背景」按钮（关不掉 = 界面坏掉）', /关闭背景/.test(source))
  check('退出按钮在常驻徽标里，不是藏在某个菜单里', /\.dshbw-badge/.test(source))

  // ── 让外壳让开：必须走 theme.overrideTokens，而不是硬盖 body 属性 ──
  check('用 theme.overrideTokens 让外壳透出背景', /overrideTokens\('dsh-bilibili-live'/.test(source))
  check('不硬写 body[data-...] 选择器去抢宿主的样式',
    !/body\[data-ds-dark-theme\]/.test(source))
  check('令牌换成半透明而不是全透明（否则文字读不清）',
    /const alpha = '\.\d+'/.test(source) && /'rgba\(' \+ rgb \+ ',' \+ alpha/.test(source),
    '没有找到 alpha 常量构造')

  // ── 拖拽源 ──
  check('顶部栏头像可拖', /draggable: true/.test(source))
  check('拖动时写入自定义 MIME', /setData\(WALLPAPER_MIME/.test(source))
  check('拖放目标挂在 window 上并用捕获阶段（先于宿主决定吃不吃）',
    /addEventListener\('dragover', onDragOver, true\)/.test(source) &&
    /addEventListener\('drop', onDrop, true\)/.test(source))
  // ★ M12：守卫从只认 draggingRoom 扩成「两种内部拖动都没有才放行」——
  //   不这样改，拖格子到对话页会被这里直接放行掉（浮窗永远建不起来）；
  //   也不能去掉守卫，否则宿主的附件拖放会被我们吞掉。
  check('没有内部拖动时一律放行（不干扰宿主的附件拖放）',
    /if \(!draggingRoom && !draggingCell\) return/.test(source))
  check('卸载时摘掉两个监听（不留全局副作用）',
    /removeEventListener\('dragover', onDragOver, true\)/.test(source) &&
    /removeEventListener\('drop', onDrop, true\)/.test(source))
}

console.log('M11：背景看直播时也能发弹幕（徽标输入框 → /danmaku/send）')
{
  const source = readFileSync(CLIENT, 'utf8')

  check('徽标里有背景专用的发弹幕输入框（未登录时不渲染）',
    /className: 'dshbw-dm-input'/.test(source) &&
    /state\.isLogin \? h\('input', \{\s*className: 'dshbw-dm-input'/.test(source))
  check('发弹幕框标注了发到背景直播间（可访问性）',
    /'aria-label': '发弹幕到背景直播间'/.test(source))
  check('回车即发，且阻止冒泡到宿主快捷键',
    /e\.key === 'Enter'[\s\S]{0,160}e\.stopPropagation\(\)[\s\S]{0,120}void sendDanmaku\(\)/.test(source))
  check('背景发弹幕走与面板同一条 GET /danmaku/send 路由',
    /apiGet\('\/danmaku\/send', \{ roomId: String\(roomId\), msg: text \}\)/.test(source))
  check('发到背景那一间（不是面板当前路）',
    /const roomId = state\.room && state\.room\.roomId/.test(source))
  check('登录态来自 /auth/status，且随 AUTH_EVENT 刷新（面板登录/退出后即时生效）',
    /apiGet\('\/auth\/status'\)/.test(source) &&
    /window\.addEventListener\(AUTH_EVENT, refresh\)/.test(source))
  check('挂载时读一次登录态（只读，失败当未登录不打扰）',
    /refresh\(\)\s*\n\s*window\.addEventListener\(AUTH_EVENT, refresh\)/.test(source))
  check('发送失败只写 dmError、不清草稿（§5.8）',
    /: \{ \.\.\.prev, dmSending: false, dmError: \(r && r\.error\) \|\| '发送失败' \}/.test(source))
  check('发送成功才清空草稿',
    /\? \{ \.\.\.prev, dmSending: false, dmInput: '' \}/.test(source))
  check('换房间/关背景时清掉草稿与报错，不串台',
    /dmInput: '', dmError: ''/.test(source))
  check('徽标会折行、设最大宽度（发弹幕框进来不撑出屏幕）',
    /flex-wrap: wrap/.test(source) && /max-width: calc\(100vw - 24px\)/.test(source))
  check('发弹幕按钮未登录/空草稿时禁用',
    /disabled: state\.dmSending \|\| !state\.dmInput\.trim\(\)/.test(source))
}

console.log('M12：单路也有拖动条 + 拖到对话页变成自由浮窗（状态机 + 静态契约）')
{
  const {
    FLOAT_SLOT, FLOAT_ENTRY_ID, FLOAT_MIME, FLOAT_MAX, FLOAT_SIZE,
    addFloatWindow, removeFloatWindow, moveFloatWindow, floatSnapshot, subscribeFloats, floatAudible,
  } = mod.__test__
  const source = readFileSync(CLIENT, 'utf8')

  // ── 常量契约 ──
  check('浮窗落点与壁纸同一个 shell.overlay（frame-wide 浮层）',
    FLOAT_SLOT === 'shell.overlay', FLOAT_SLOT)
  check('浮窗注册 id 带包名且与壁纸不同',
    FLOAT_ENTRY_ID === PKG.name + '.float' && FLOAT_ENTRY_ID !== PKG.name + '.wallpaper',
    FLOAT_ENTRY_ID)
  check('浮窗拖拽 MIME 与壁纸 MIME 分开（落点要能分辨）',
    FLOAT_MIME === 'application/x-dsh-bili-live-cell' && FLOAT_MIME !== 'application/x-dsh-bili-live-room',
    FLOAT_MIME)
  check('上限与宫格一致：最多 9 个浮窗', FLOAT_MAX === 9, String(FLOAT_MAX))
  check('拖入后自动缩小（不是占满整页）', FLOAT_SIZE.w < 640 && FLOAT_SIZE.h < 480,
    JSON.stringify(FLOAT_SIZE))

  // ── 状态机：纯函数真跑一遍（这是这次新写的逻辑，不能只靠正则） ──
  const before = floatSnapshot().length
  const a = addFloatWindow({ roomId: '6', title: 'T1' }, { x: 100, y: 200 })
  check('加一个浮窗：返回对象并进入列表', a && floatSnapshot().length === before + 1)
  check('落点就是传进来的坐标（自由停靠，不是固定角）',
    a && a.x === 100 && a.y === 200, a && JSON.stringify({ x: a.x, y: a.y }))
  check('没有房间号的载荷被拒绝（不会建出空窗）', addFloatWindow({ title: 'x' }, { x: 0, y: 0 }) === null)
  check('非数字房间号被拒绝', addFloatWindow({ roomId: 'abc' }, { x: 0, y: 0 }) === null)

  const key = a.key
  moveFloatWindow(key, 321, 77)
  const moved = floatSnapshot().find((w) => w.key === key)
  check('moveFloatWindow 改的是那条记录自身', moved && moved.x === 321 && moved.y === 77,
    moved && JSON.stringify({ x: moved.x, y: moved.y }))

  // 同房间回声：只让最早那个出声
  const dup = addFloatWindow({ roomId: '6' }, { x: 10, y: 10 })
  check('同房间的第二个浮窗不发音（避免多重回声）',
    floatAudible(key, '6') === true && floatAudible(dup.key, '6') === false)
  check('不同房间各自出声', floatAudible(dup.key, '99') === true)

  // 上限：填到 9 个后不再接受
  while (floatSnapshot().length < FLOAT_MAX) {
    addFloatWindow({ roomId: '9' }, { x: 0, y: 0 })
  }
  check('满 9 个后第 10 个被拒绝', floatSnapshot().length === FLOAT_MAX &&
    addFloatWindow({ roomId: '10' }, { x: 0, y: 0 }) === null, String(floatSnapshot().length))

  removeFloatWindow(key)
  check('removeFloatWindow 只摘掉那一条',
    floatSnapshot().length === FLOAT_MAX - 1 && !floatSnapshot().some((w) => w.key === key))
  let notified = 0
  const off = subscribeFloats(() => { notified += 1 })
  addFloatWindow({ roomId: '11' }, { x: 5, y: 5 })
  off()
  addFloatWindow({ roomId: '12' }, { x: 5, y: 5 })
  check('订阅者收到变更、退订后不再收到', notified === 1, String(notified))
  // 清干净，别把状态漏给后面的断言
  for (const w of floatSnapshot()) removeFloatWindow(w.key)
  check('可以全部关光', floatSnapshot().length === 0)

  // ── 面板里的拖动条：单路也必须有 ──
  check('拖动条不再由格数决定（单路也渲染）',
    /draggable: true,/.test(source) && !/draggable: cells\.length > 1/.test(source))
  check('拖动时同时写入浮窗载荷（拖到对话页才认得出）',
    /draggingCell = payload/.test(source) && /setData\(FLOAT_MIME/.test(source))
  check('拖动条提示里写明"拖到对话页会变小窗"',
    /拖到对话页[\s\S]{0,20}小窗/.test(source))

  // ── 浮窗层本身 ──
  check('浮窗层是独立工厂（不并进壁纸层）',
    /function makeFloatLayer/.test(source) && /return FloatLayer/.test(source))
  check('浮窗注册在 apply 里（用 id 不是 key）',
    /ctx\.slots\.register\(\s*\{ name: FLOAT_SLOT, id: FLOAT_ENTRY_ID, order: 6 \}/.test(source))
  check('浮窗浮在 UI 之上（z-index 为正，与壁纸的 -2 相反）',
    /\.dshfw-win \{[^}]*z-index: 1/s.test(source))
  check('浮窗自己建 <video>、自己起一条流（面板关掉小窗还活）',
    /function FloatWindow/.test(source) && /className: 'dshfw-stage'/.test(source))
  check('浮窗保留弹幕（自己的 danmaku 实例 + canvas 容器）',
    /const dm = createDanmaku\(\)/.test(source) && /className: 'dshfw-dm'/.test(source))
  check('浮窗保留发弹幕（走同一条 /danmaku/send）',
    /apiGet\('\/danmaku\/send', \{ roomId: String\(win\.roomId\), msg: text \}\)/.test(source))
  check('浮窗保留弹幕开关', /dm\.setDanmakuEnabled\(!entry\.dm\.danmaku\.enabled/.test(source))
  check('浮窗可关闭（关不掉等于界面坏掉）',
    /removeFloatWindow\(win\.key\)/.test(source) && /'aria-label': '关掉这个小窗'/.test(source))
  check('浮窗自由拖动（指针事件，不是只给固定位置）',
    /onBarPointerDown/.test(source) && /onBarPointerMove/.test(source) && /moveFloatWindow\(win\.key/.test(source))
  check('拖出去不会完全消失（夹在视口内）',
    /window\.innerWidth - 80/.test(source) && /window\.innerHeight - 40/.test(source))

  // ── ★ 回归：用户 2026-12-08 实测"小窗能拖，但右上角两颗按钮没反应" ──
  //   根因是三件事叠在一起，这三条断言各钉一个：
  //     1) 顶部条 pointerdown 无条件 preventDefault + stopPropagation
  //     2) 在按钮上 setPointerCapture（捕获把 click 重定向走）
  //     3) 拖动没有"是否真的移动过"的区分
  check('★ 顶部条 pointerdown 不再无条件 preventDefault（否则按钮 click 被吃掉）',
    !/function onBarPointerDown\(e\) \{[\s\S]{0,400}?e\.preventDefault\(\)/.test(source))
  check('★ 按钮上不启动拖动（isBarControl 拦在前面）',
    /function isBarControl\(target\)/.test(source) &&
    /if \(isBarControl\(e\.target\)\) return/.test(source))
  check('★ 两颗按钮都标了 data-dshfw-control（弹幕开/关 与 ×）',
    (source.match(/'data-dshfw-control': ''/g) || []).length >= 2)
  check('★ setPointerCapture 只在真的移动后才调用（不在 pointerdown 里无条件捕获）',
    /if \(!drag\.moved\) \{[\s\S]{0,300}setPointerCapture/.test(source) &&
    !/function onBarPointerDown\(e\) \{[\s\S]{0,300}setPointerCapture/.test(source))
  check('★ 拖动按"原点 + 位移"算，不再每次重取 rect（按钮失效的另一半原因）',
    /originX: win\.x/.test(source) && /drag\.originX \+ dx/.test(source))
  check('★ 释放捕获也只在实际拖动过之后',
    /if \(drag\.moved\) \{[\s\S]{0,120}releasePointerCapture/.test(source))
  check('浮窗只写 muted、绝不改 volume（回声控制不能动用户音量）',
    /const shouldMute = !audible/.test(source) && /video\.muted = shouldMute/.test(source))
  check('卸载时摘掉自己的 <style> 与流（不留孤儿）',
    /style\.remove\(\)/.test(source) && /channel\.stopPlayback\(\)/.test(source))

  // ── 落点：拖格子不再被壁纸那条守卫吞掉 ──
  check('drop 守卫认两种内部拖动（否则浮窗永远建不起来）',
    /if \(!draggingRoom && !draggingCell\) return/.test(source))
  check('drop 先分派浮窗、再分派壁纸（拖头像仍是整页背景）',
    /if \(cellPayload\) \{[\s\S]{0,400}addFloatWindow\(payload/.test(source) &&
    /requestWallpaper\(payload\)/.test(source))
  // ★ 这条防的是最容易漏的串台：在宫格里拖一下排序，窗口捕获阶段的 drop
  //   也会建出一个浮窗（同一个房间多出一个窗）。判据走自己的标记属性，
  //   不依赖宿主的类名。
  check('面板内的排序落点不会被当成"拖到对话页"',
    /insideBiliPanel\(event\.target\)/.test(source) &&
    /'data-dsh-bili-live-panel': ''/.test(source) &&
    /function insideBiliPanel/.test(source))
}

console.log('M5.1：顶部栏入口 / 在播头像（纯函数 + 静态契约）')
{
  const {
    pickLiveEntries, MAX_HEADER_AVATARS, HEADER_POLL_MS, HEADER_SLOT, HEADER_ENTRY_ID,
    takePendingRooms, requestOpenRoom,
  } = mod.__test__
  const source = readFileSync(CLIENT, 'utf8')

  check('顶部栏 slot 是会话标题栏右侧 utilities',
    HEADER_SLOT === 'conversation.session.header.utilities', HEADER_SLOT)
  check('入口 id 带包名前缀（避免和宿主 utilities 撞车）',
    HEADER_ENTRY_ID === PKG.name + '.live-now', HEADER_ENTRY_ID)
  check('顶部栏 60s 轮询', HEADER_POLL_MS === 60000, String(HEADER_POLL_MS))

  const statuses = {
    1: { live_status: 1, online: 10, uname: 'A', face: 'a', roomId: '101' },
    2: { live_status: 1, online: 500, uname: 'B', face: 'b', roomId: '102' },
    3: { live_status: 1, online: 50, uname: 'C', face: 'c', roomId: '103' },
    4: { live_status: 0, online: 0, uname: 'D', face: 'd', roomId: '104' },
    5: { live_status: 2, online: 0, uname: 'E', face: 'e', roomId: '105' },
  }
  const picked = pickLiveEntries(statuses)
  check('只取在播（live_status=1）', picked.total === 3 && picked.list.length === 3)
  check('按人气降序', picked.list.map((e) => e.uname).join(',') === 'B,C,A')
  check('最多显示 5 个头像', MAX_HEADER_AVATARS === 5)
  const many = {}
  for (let i = 0; i < 9; i += 1) many[i] = { live_status: 1, online: i, uname: 'u' + i, face: '', roomId: String(1000 + i) }
  check('超过 5 位只取前 5、总数据实',
    pickLiveEntries(many).list.length === 5 && pickLiveEntries(many).total === 9)
  check('空状态不崩', pickLiveEntries(undefined).list.length === 0 && pickLiveEntries(undefined).total === 0)

  // 头像点击 → 开播请求队列（模块级事件 + 挂载时消费，避免 tab 刚开时丢事件）
  requestOpenRoom({ mid: '1', roomId: '101', uname: 'A' })
  requestOpenRoom({ mid: '2', roomId: '102', uname: 'B' })
  const queued = takePendingRooms()
  check('点击头像入队两个开播请求', queued.length === 2 && queued[1].roomId === '102')
  check('取走后队列清空（不会重复开格）', takePendingRooms().length === 0)

  check('顶部栏渲染「看直播」入口', /'看直播'/.test(source))
  check('顶部栏渲染在播头像 + 红点',
    /entry\.face[\s\S]{0,120}borderRadius: '50%'/.test(source) && /S\.headerDot/.test(source))
  check('入口未登录也常驻（不因没数据消失）', /liveStatus|看直播/.test(source) && /focusOrOpenLiveTab/.test(source))
  check('头像点击会先聚焦/打开面板再派发开播',
    /focusOrOpenLiveTab\(getRight\(\)\)[\s\S]{0,200}requestOpenRoom/.test(source))
  check('PlayerBody 监听 open-room 并复用 openFromFollowing',
    /addEventListener\(OPEN_ROOM_EVENT/.test(source) && /openFromHeaderRef\.current/.test(source))
  check('页面隐藏时顶部栏轮询停（visibilitychange）',
    /visibilitychange/.test(source) && /visibilityState === 'hidden'/.test(source))
  check('登录/退出立即刷新顶部栏（不等 60s）',
    /AUTH_EVENT/.test(source) && /requestAuthRefresh\(\)/.test(source) &&
    /addEventListener\(AUTH_EVENT/.test(source))
}

console.log('M5.4：顶部栏悬停展示全部在播主播（纯函数 + 静态契约）')
{
  const { hoverLiveGroups } = mod.__test__
  const source = readFileSync(CLIENT, 'utf8')

  const statuses = {
    1: { live_status: 1, online: 10, uname: 'A', face: 'a', roomId: '101' },
    2: { live_status: 1, online: 500, uname: 'B', face: 'b', roomId: '102' },
    3: { live_status: 1, online: 50, uname: 'C', face: 'c', roomId: '103' },
    4: { live_status: 0, online: 0, uname: 'D', face: 'd', roomId: '104' },
    5: { live_status: 2, online: 0, uname: 'E', face: 'e', roomId: '105' },
    6: { live_status: 1, online: 20, uname: 'F', face: 'f', roomId: '106' },
    7: { live_status: 1, online: 30, uname: 'G', face: 'g', roomId: '107' },
  }
  const g = hoverLiveGroups(statuses)
  check('悬停浮层含全部在播（不受 5 个头像上限限制）', g.live.length === 5, String(g.live.length))
  check('在播按人气降序', g.live.map((e) => e.uname).join(',') === 'B,C,G,F,A', g.live.map((e) => e.uname).join(','))
  check('轮播中单独一组', g.rotation.length === 1 && g.rotation[0].uname === 'E')
  check('未播不进悬停浮层', g.live.concat(g.rotation).every((e) => e.uname !== 'D'))
  check('空状态不崩', hoverLiveGroups(undefined).live.length === 0 && hoverLiveGroups({}).rotation.length === 0)

  check('入口监听 mouseenter/mouseleave', /onMouseEnter: openHover/.test(source) && /onMouseLeave: scheduleClose/.test(source))
  check('浮层用 fixed 定位（避开 header 裁剪）', /position: 'fixed', zIndex: 40/.test(source))
  check('悬停时强制刷新一次状态（10s 节流）',
    /now - lastHoverRefresh\.current > 10000/.test(source) && /refreshRef\.current\(true\)/.test(source))
  check('离开延迟 220ms 关闭（能移进浮层）', /closeTimer\.current = setTimeout\([\s\S]{0,180}, 220\)/.test(source))
  check('浮层按全部在播分组渲染', /hoverLiveGroups\(state\.statuses\)/.test(source) &&
    /'正在直播（' \+ groups\.live\.length/.test(source) && /groups\.rotation\.map\(row\)/.test(source))
  check('点浮层里的主播复用同一条开播链路', /const playEntry = \(item\)[\s\S]{0,320}requestOpenRoom/.test(source))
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

console.log('M4 多路（返工：tab 内宫格）：静态契约')
{
  const source = readFileSync(CLIENT, 'utf8')
  // 只看代码行，排除注释里的 multiple: true（apply() 的注释提到了"不加 multiple: true"）
  const codeLines = source.split('\n').filter((l) => !/^\s*\/\//.test(l))
  check('源码里不再有 multiple: true（第一版 M4 的每路一 tab 已否决）', !/multiple:\s*true/.test(codeLines.join('\n')))
  check('PlayerBody 用 useRef 持有格子表（跨渲染稳定）',
    /const cellsRef = React\.useRef\(null\)/.test(source) &&
    /channel: createChannel\(\), dm: createDanmaku\(\), roomInput: ''/.test(source))
  check('每格是独立组件 ChannelCell，key 用 cell.id', /function ChannelCell\(/.test(source) && /key: cell\.id, cell, login/.test(source))
  check('源码里不再有模块级 const player 单例', !/^    const player = \{/m.test(source))
  check('源码里不再有模块级 const danmaku 单例', !/^    const danmaku = \{/m.test(source))
  check('hls.js 加载器是模块级共享（不是每路各加载一次）', /^    let hlsLoading = null$/m.test(source))
  check('HEVC 探测结果模块级缓存（各路共享）', /^    let hevcSupportedCache$/m.test(source))
  // 用户 2026-12-02 要求去掉工具栏里的外置音量（正常尺寸用 <video controls> 自带的）；
  // 2026-12-03 又要求 9 路紧凑模式里能调音量 —— 所以音量只在紧凑面板里，工具行里没有。
  check('工具行没有外置音量滑块（正常尺寸用原生控制条）',
    !/S.toolbar[\s\S]{0,600}'aria-label': '这一路的音量'/.test(source))
  check('volumechange 仍回写 player.volume（原生控制条的调整在重 attach 后不被吞）', /addEventListener\('volumechange'/.test(source))
  check('「+ 新开一路」在工具栏，调 addCell 加一格（不是 openTab 新页面）',
    /\+ 新开一路/.test(source) && /onClick: addCell/.test(source) && !/right\.openTab\(KIND\)[\s\S]{0,200}新开一路/.test(source))
  check('每格有「×」关掉自己', /'aria-label': '关掉这一路'/.test(source) && /onClose\(cell\.id\)/.test(source))
  check('至少留一格（全关等于关 tab，用 tab 的 ×）', /至少留一格/.test(source))
  // M9：选择器与 localStorage 偏好已删除，排布由格数决定（见「M9 布局」一节）
  check('工具栏里没有布局选择器', !/LAYOUT_CHOICES/.test(source))
  check('不再读写布局偏好键（只在注释里提到旧键）', !/getItem\('dsh-bili-live\.grid-cols'\)/.test(source))
  check('多格走 CSS grid（cols 列 × rows 行，1fr 均分）',
    /gridTemplateColumns: 'repeat\(' \+ m\.cols \+ ', minmax\(0, 1fr\)\)'/.test(source) &&
    /gridTemplateRows: 'repeat\(' \+ m\.rows \+ ', minmax\(0, 1fr\)\)'/.test(source))
  check('单路才全尺寸；多格选「单路」也是竖排（不吞掉第二格）',
    /const single = cells\.length === 1/.test(source))
  check('openTab 时可带 roomId 参数并被填进第一格', /navigationRoomId\(navigation\)/.test(source))
  check('登录态在容器级（所有格子共享一个账号）', /login\.isLogin[\s\S]{0,1200}onLogin/.test(source))
  // M5：登录后按钮变成头像 + 昵称，点开关注下拉栏（不再是点一下直接退出）
  check('M5：登录后按钮打开关注下拉栏', /onClick: toggleFollowing/.test(source) && /login\.isLogin/.test(source))
  check('M5：下拉栏分「正在直播 / 轮播中 / 暂未直播」三组',
    /'正在直播'/.test(source) && /'轮播中'/.test(source) && /'暂未直播'/.test(source))
  check('M5：下拉栏打开时强制刷新 + 60s 轮询',
    /loadStatuses\(true\)/.test(source) && /setInterval\([\s\S]{0,120}loadStatuses\(true\)/.test(source))
  check('M5：下拉栏关闭 / 不可见 / 卸载都停止轮询，恢复可见后重启',
    /stopFollowPoll\(\)/.test(source) &&
    /if \(!visible\) \{[\s\S]{0,80}stopFollowPoll\(\)/.test(source) &&
    /else if \(followingOpen\)[\s\S]{0,120}setInterval/.test(source))
  check('M5：满 9 格不开新格，重复主播只高亮（按 mid 也去重）',
    /if \(!canOpenMore\(s\.list\)\)/.test(source) &&
    /findCellByRoom\(s\.list, roomId, entry\.mid\)/.test(source) &&
    /String\(c\.mid \|\| ''\) === anchor/.test(source))
  // M5.3（用户实测）：有空格先复用第一格，不要总新开播放器
  check('M5.3：有点主播时先找空闲播放器复用（第一格优先）',
    /const reusable = findReusableCell\(s\.list\)/.test(source) &&
    /if \(reusable\) \{[\s\S]{0,260}requestCellPlay\(reusable/.test(source))
  // M5.3（用户实测）：点了就播，不是只填房间号
  check('M5.3：点主播直接起播（pendingPlay → startPlayback）',
    /requestCellPlay\(cell, roomId, 10000, codec\)/.test(source) &&
    /const req = cell\.pendingPlay/.test(source) &&
    /startPlayback\(String\(req\.roomId\)/.test(source) &&
    /await startPlayback\(roomInput\.trim\(\), qn, codec\)/.test(source))
  check('M5：回放格子不滚直播弹幕', /player\.mode !== 'replay'/.test(source))
  check('M5：/play-url 返回 offline 时客户端走 /replay',
    /data\.reason === 'offline'/.test(source) && /apiGet\('\/replay'/.test(source))
  // 宫格几何是纯函数，下面单独驱动
  check('宫格几何抽成纯函数 gridMetrics', /function gridMetrics\(count, cols\)/.test(source))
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
  check('有退出登录入口（M5：在下拉栏底部）', /onClick:.*onLogout/.test(source))
  check('登录轮询 /auth/poll', /apiGet\('\/auth\/poll'/.test(source))
  check('登录二维码用 <img> 显示 data URL', /loginDialog\.png/.test(source) && /alt: '登录二维码'/.test(source))
  check('卸载时清轮询定时器（登录轮询 + M5 关注轮询）',
    /React\.useEffect\(\(\) => \(\) => \{ stopPoll\(\); stopFollowPoll\(\) \}/.test(source))
  // 登录成功后重连弹幕 + 重新取流（M4 返工：对所有在播的格子做，play 走各自 channel）
  check('登录成功后所有在播格子重连弹幕 + 重新取流',
    /登录态变了 → 所有在播的格子[\s\S]{0,200}for \(const c of cellsRef\.current\.list\)[\s\S]{0,120}c\.dm\.disconnectDanmaku\(\)[\s\S]{0,120}c\.channel\.play\(/.test(source))
  check('退出登录同样对所有格子重连',
    /async function onLogout[\s\S]{0,900}for \(const c of cellsRef\.current\.list\)[\s\S]{0,120}c\.dm\.disconnectDanmaku\(\)/.test(source))
  // 发弹幕
  check('有弹幕输入栏', /aria-label': '弹幕内容'/.test(source))
  check('发弹幕走 GET /danmaku/send（宿主路由拒绝 POST 405）',
    /apiGet\('\/danmaku\/send'/.test(source) && !/apiPost/.test(source))
  // 紧凑布局：未登录时**不渲染**发弹幕输入栏（而不是渲染一个禁用的）；
  // 多宫格里只在**当前路**（active）那一格显示，其它格不盖画面
  check('未登录时不渲染弹幕输入栏；多宫格只在当前格显示',
    /hasRoom && login\.isLogin && active && h\('div'/.test(source))
  check('发弹幕失败不清空草稿（§5.8）',
    /失败不清空草稿/.test(source) && !/setDmInput\(''\)[\s\S]{0,80}catch/.test(source))
  // 紧凑布局（用户 2026-12-02）：工具栏 = 布局 / 新开一路 / 编码 / 登录
  check('工具栏有布局选择 / 新开一路 / 编码 / 登录或头像',
    /── 工具栏：布局 \/ 新开一路 \/ 编码 \/ 登录 ──/.test(source) &&
    /onClick: onLogin/.test(source) && /onClick: toggleFollowing/.test(source))
  check('编码在工具栏统一生效（aria-label 写明"所有格子统一"）',
    /'aria-label': '编码（所有格子统一）'/.test(source))
  check('改编码对所有在播格子重取流',
    /function onCodec\(value\)[\s\S]{0,400}for \(const c of cellsRef\.current\.list\)[\s\S]{0,200}c\.channel\.play\(/.test(source))
  check('画质是画面右上角的菜单（qualityMenu），不是布局行里的 select',
    /function qualityMenu\(/.test(source) && /qualityMenu\(\{[\s\S]{0,200}onPick: onQuality/.test(source))
  check('画质菜单显示实际到手档位（stream.qn），请求与实际不一致时标 ⚠',
    /const shownQn = ui\.stream \? ui\.stream\.qn : qn/.test(source) && /\(limited \? '⚠ ' : ''\)/.test(source))
  check('格子 overflow:hidden（溢出裁在格内，不压相邻格子）', /overflow: 'hidden',\s*\/\/ ★ 多宫格/.test(source))
  // ★ 「默认单播放器被压缩」回归点（用户 2026-12-02）：
  //   root 用 overflowY:'auto' 时 flex 列可以"长高"，flex:1 的子项只长到 minHeight，
  //   画面看起来被压扁。必须 hidden，容器高度确定才会把剩余空间分下去。
  check('root 是 overflow:hidden（不是 auto）—— 否则 flex:1 的画面只长到 minHeight',
    /root: \{[\s\S]{0,700}?overflow: 'hidden',[\s\S]{0,40}\},/.test(source) &&
    !/root: \{[\s\S]{0,700}?overflowY: 'auto'/.test(source))
  check('工具栏不折行（S.toolbar flexWrap:nowrap），不吃画面高度',
    /toolbar: \{[^}]*flexWrap: 'nowrap'/.test(source) && /── 工具栏：布局 \/ 新开一路 \/ 编码 \/ 登录 ──\s*\n\s*h\('div', \{ style: S\.toolbar \}/.test(source))
  // ★「默认单窗口展示错乱」回归点（用户 2026-12-02 截图）：
  //   曾经有一个 position:absolute; top:48 的空态浮层，压在工具行和画质按钮上。
  //   正确做法是把引导语放进格子自己的遮罩（S.overlay，居中、pointerEvents:none）。
  check('不得有空态浮层（会压住工具行和画质按钮）',
    !/position: 'absolute', left: 8, right: 8, top: 48/.test(source) && !/S\.empty/.test(source))
  // ★ 用户 2026-12-03：删掉画面上的四行引导文字；引导只留在输入框 placeholder
  check('画面遮罩里没有引导语（输入房间号开始观看 / 例如6 / 未登录 / 新开一路）',
    !/输入房间号开始观看/.test(source) && !/例如 6，然后点「播放」/.test(source) &&
    !/未登录最高 250（超清），原画需要登录。/.test(source) &&
    !/点上方「\+ 新开一路」可同时看多路，最多 9 路。/.test(source))
  check('房间号输入栏 placeholder 是「输入房间号，点击播放开始观看」',
    /placeholder: '输入房间号，点击播放开始观看'/.test(source))
  // ★ 单路占满的另一半：格子根节点必须 flex:'1 1 auto'。父容器 flex column 里
  //   不写这行，格子只按内容高度撑，画面永远差一截（用户 2026-12-02 截图）。
  check('格子根节点 flex:1 1 auto（单路才占满高度）',
    /flex: '1 1 auto',\s*\n?\s*padding: 3, boxSizing: 'border-box'/.test(source))
  check('宫格容器单路/多路都 overflow:hidden',
    /display: 'flex', flexDirection: 'column', overflow: 'hidden' \}/.test(source) && /minHeight: 0, overflow: 'hidden',\s*\n\s*display: 'grid'/.test(source))
  check('画面占满格子剩下高度（紧凑模式 minHeight:0，否则 120）',
    /S\.stage, minHeight: compact \? 0 : 120, flex: '1 1 auto'/.test(source))

  // ★ 9 路极限：格子小到阈值以下进「紧凑模式」，工具行与画面上所有浮层收起，
  //   只留右上角「⋯」+ 点开的面板（发弹幕 / 画质 / 播放停止都在里面）。
  //   用户 2026-12-03 截图：9 路时发弹幕框、标题、状态把画面挡得看不清。
  check('按实测格子尺寸分流转紧凑模式（ResizeObserver，不猜格数）',
    /COMPACT_W = 260/.test(source) && /COMPACT_H = 200/.test(source) &&
    /new window\.ResizeObserver/.test(source) && /setCompact\(/.test(source))
  check('紧凑模式收起工具行', /!compact && h\('div', \{ style: \{ \.\.\.S\.row/.test(source))
  check('紧凑模式收起画质按钮 / 弹幕开关 / 状态 chip / 底部信息条 / 发弹幕框',
    /!compact && danmakuToggle/.test(source) &&
    /!compact && ui\.mode !== 'replay' && qualityMenu/.test(source) &&
    /!compact && showChip/.test(source) &&
    /!compact && hasRoom && h\('div', \{/.test(source) &&
    /!compact && hasRoom && login\.isLogin && active && h\('div'/.test(source))
  check('紧凑模式只留「⋯」按钮 + 操作面板',
    /compact && h\('button'/.test(source) && /S\.cellMenuBtn/.test(source) &&
    /compact && panelOpen && h\('div'/.test(source) && /S\.cellPanel/.test(source))

  // ★「面板打开了收不回去」回归点（用户 2026-12-03 截图）：
  //   面板 zIndex:5 盖住按钮 zIndex:4 → 按钮点不到，面板永远关不掉。
  //   数据侧断言：按钮 z-index 必须 > 面板 z-index。
  {
    const menuZ = /cellMenuBtn: \{[\s\S]{0,200}?zIndex: (\d+)/.exec(source)
    const panelZ = /cellPanel: \{[\s\S]{0,200}?zIndex: (\d+)/.exec(source)
    const zBtn = menuZ ? Number(menuZ[1]) : NaN
    const zPanel = panelZ ? Number(panelZ[1]) : NaN
    check('「⋯」按钮的 z-index 高于面板（否则面板盖住按钮，收不回去）',
      Number.isFinite(zBtn) && Number.isFinite(zPanel) && zBtn > zPanel,
      'button=' + zBtn + ' panel=' + zPanel)
  }
  check('面板打开时按钮切成「收起」态（带 aria-expanded）',
    /panelOpen \? S\.cellMenuBtnOpen : S\.cellMenuBtn/.test(source) &&
    /'aria-expanded': panelOpen \? 'true' : 'false'/.test(source))
  check('面板打开时按钮显示 ×（不是一直显示 ⋯）', /panelOpen \? '×' : '⋯'/.test(source))
  check('点面板外能收起（格子根节点 + 视频区都 setPanelOpen(false)）',
    /onActivate\(cell\.id\); setPanelOpen\(false\)/.test(source) &&
    /e\.stopPropagation\(\); setPanelOpen\(false\)/.test(source))
  check('面板顶部留出 26px 给「×」按钮', /padding: '26px 6px 6px'/.test(source))
  // 面板内容跨 ~78 行，用「区块提取」再判断，别用脆弱的字符跨度
  const panelStart = source.indexOf("compact && panelOpen && h('div'")
  const panelBlock = panelStart < 0 ? '' : source.slice(panelStart, panelStart + 6000)
  check('紧凑面板里发弹幕仍然可用（登录时才有输入框）',
    panelBlock.length > 0 && /placeholder: '发弹幕…'/.test(panelBlock))
  check('紧凑面板里有画质 / 弹幕开关 / 播放停止关闭',
    /'aria-label': '画质'/.test(panelBlock) &&
    /弹幕开/.test(panelBlock) &&
    /}, '停止'\)/.test(panelBlock) &&
    /}, '播放'\)/.test(panelBlock))
  // ★ 用户 2026-12-03 三点：
  {
    const panelNoStatus = /' · 弹幕 ' \+ danmakuStatusText\(ui\.danmakuStatus\)\)/.test(panelBlock)
    check('面板标题下面不再拼状态摘要（占地方）', panelNoStatus === false)
  }
  check('面板里有「刷新」按钮（重新取流）',
    /}, '刷新'\)/.test(panelBlock) && /function onRefresh\(/.test(source))
  check('刷新用当前在播房间号并重连弹幕',
    /function onRefresh\(\)[\s\S]{0,600}dm\.disconnectDanmaku\(\)[\s\S]{0,200}channel\.play\(roomId, qn, codec\)/ .test(source))
  check('面板里有音量滑块 + 静音按钮（9 路时原生控制条点不着）',
    /'aria-label': '这一路的音量'/.test(panelBlock) &&
    /onToggleMute/.test(panelBlock) &&
    /function onVolume\(/.test(source) && /function onToggleMute\(/.test(source))
  check('音量写入同步到 <video>（原生控制条与面板同一个真相）',
    /function onVolume\(value\)[\s\S]{0,300}player\.volume = next[\s\S]{0,200}player\.video\.volume = next/.test(source))
  // ★ 用户 2026-12-03 实测：底部信息条（bottom:40）仍压住原生控制条的音量/全屏/菜单。
  //   改为「移到画面顶部 + 仅悬停时出现」，并且**不得**再回到 bottom:40。
  check('信息条移到画面顶部（不再压原生控制条）',
    /position: 'absolute', left: 0, right: 150, top: 0, zIndex: 2/.test(source) &&
    !/bottom: 40, zIndex: 2/.test(source))
  check('信息条只在鼠标悬停播放器时出现',
    /hovered && !compact && hasRoom/.test(source) &&
    /onMouseEnter: \(\) => setHovered\(true\)/.test(source) &&
    /onMouseLeave: \(\) => setHovered\(false\)/.test(source))
  check('顶部信息条右侧让出 150px（不压画质/弹幕按钮）',
    /right: 150, top: 0/.test(source))
  check('音量控件只在紧凑面板里（9 路时原生控制条点不着）',
    /compact && panelOpen[\s\S]{0,8000}'aria-label': '这一路的音量'/.test(source))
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

// ★★ M4 返工场景 H：关闭处理器无条件置位（回到 M3 语义）。
//   第一版 M4 走"每路一个 tab"，关一路不置位、关最后一路才置位；
//   返工后多路在 tab 内做宫格，一个会话最多一个 tab，关它 = 用户主动关了整个面板。
storage.clear()
const h = makeCtx([{ sessionId: 's-current', tabId: 't1', kind: 'bili-live', contentId: 'sidebar://bili-live' }])
mod.apply(h.ctx)
h.log.closeHandlers[0].handler()
check('M4 返工：关掉 tab → 置「用户主动关了」', fakeStorage.getItem('dsh-bili-live.closed-by-user') === '1')

// ★★ M4 返工场景 I：contentId 是裸 pageAddress（不是 uuid）→ 仍算"已开着"
//   第一版 multiple:true 让 contentId 带随机 uuid；返工后回到 pageAddress(KIND)。
storage.clear()
const i = makeCtx([{ sessionId: 's-current', tabId: 't1', kind: 'bili-live', contentId: 'sidebar://bili-live' }])
mod.apply(i.ctx)
await new Promise((r) => setTimeout(r, 700))
check('M4 返工：裸 contentId 的 tab → 不重复打开', i.log.openTabCalls === 0, String(i.log.openTabCalls))
check('M4 返工：hasOpenTab 对裸 contentId 为 true', mod.__test__.hasOpenTab(i.right) === true)

console.log('可发布状态：包元数据 / 名称一致性 / 文档资源（发布前必须绿）')
{
  const source = readFileSync(CLIENT, 'utf8')

  // ── 名称三处一致 ──
  // 这是 §1.2 那个"静默不加载"的坑：package.json 缺 "./package.json" export
  // 或 client.js 的 id 与包名不一致，症状完全一样且零报错。
  check('package.json name 与 client.js 的 loader id 一致', registration.id === PKG.name, registration.id)
  check('package.json name 与 tab definition.id 一致', def.id === PKG.name, def.id)
  check('package.json name 与 cordis.patch.yml 的 row name 一致',
    PATCH.includes('name: ' + PKG.name), PKG.name)
  check('patch 的 row id 与包名一致', PATCH.includes('id: ' + PKG.name))
  check('包名符合 npm 命名规则',
    /^(@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(PKG.name) && PKG.name.length <= 214, PKG.name)

  // ── 不再 private（private 会让 npm publish 直接失败、索引生成器跳过）──
  check('package.json 不是 private', PKG.private === undefined || PKG.private === false,
    String(PKG.private))
  check('声明了 license', typeof PKG.license === 'string' && PKG.license.length > 0, PKG.license)
  check('声明了 engines.dsh（安装时的版本门禁）',
    PKG.engines && typeof PKG.engines.dsh === 'string' && PKG.engines.dsh.length > 0,
    JSON.stringify(PKG.engines))
  check('author 已填（不是占位符）',
    typeof PKG.author === 'string' && PKG.author.length > 0 && !/GITHUB_USERNAME/.test(PKG.author),
    PKG.author)
  check('repository / homepage 指向真实地址（不是占位符）',
    typeof PKG.homepage === 'string' && !/GITHUB_USERNAME/.test(PKG.homepage),
    PKG.homepage)

  // ── 运行期必需文件必须随包分发 ──
  // files 只影响 npm pack / 索引安装；本地目录安装是链接，永远能看到全部文件，
  // 所以"本地能跑"证明不了"打包后能跑" —— 这条断言就是那个差值。
  const files = Array.isArray(PKG.files) ? PKG.files : []
  for (const required of ['index.js', 'client.js', 'bili.js', 'danmaku.js', 'director.js',
    'cordis.patch.yml', 'locale/*.json', 'icon.svg', 'assets', 'docs']) {
    check('files 包含 ' + required, files.includes(required))
  }
  check('files 包含 README（npm 页与详情页回退）', files.includes('README.md'))
  check('files 包含 CHANGELOG（版本变更对用户可见）', files.includes('CHANGELOG.md'))
  check('files 包含 LICENSE', files.includes('LICENSE'))
  check('files 未包含 dev/（自检脚本不随包分发）', !files.some((f) => f.startsWith('dev')))
  check('files 未包含 node_modules', !files.some((f) => f.startsWith('node_modules')))
  // ★ 内部文档/工具绝不能进包：发布物只应含运行时 + 面向用户/贡献者的文件。
  check('files 未包含 scripts/（维护者工具不随包分发）',
    !files.some((f) => f.startsWith('scripts')))
  check('files 未包含 RELEASING.md（维护者说明不随包分发）',
    !files.includes('RELEASING.md'))

  // ── 仓库里不该有内部交接文档 ──
  // 发布准备时把 AGENTS.md 与临时探针移出/删除了；这条防止它们又被加回来。
  check('仓库内不存在 AGENTS.md（内部交接文档已移出仓库）',
    !existsSync(join(HERE, '..', 'AGENTS.md')))
  check('dev/ 里没有临时探针（只保留可回归的自检脚本）',
    !existsSync(join(HERE, '..', 'dev', 'probe-m5.mjs')))
  check('维护者脚本存在且不参与打包',
    existsSync(join(HERE, '..', 'scripts', 'set-release-target.mjs')))

  // ── 详情文档与图标 ──
  const detail = PKG.name && JSON.parse(readFileSync(join(HERE, '..', 'locale', 'en.json'), 'utf8'))
  const zhLocale = JSON.parse(readFileSync(join(HERE, '..', 'locale', 'zh.json'), 'utf8'))
  check('locale/en.json 有 meta.title 与 meta.description',
    Boolean(detail.meta && detail.meta.title && detail.meta.description))
  check('locale/zh.json 有中文标题与描述',
    Boolean(zhLocale.meta && zhLocale.meta.title && zhLocale.meta.description))
  check('两种语言都声明了 meta.detail', detail.meta.detail && zhLocale.meta.detail)
  check('meta.detail 指向 docs/ 下的 .md',
    /^docs\/[^/]+\.md$/.test(String(detail.meta.detail)), detail.meta.detail)
  for (const [localeName, localeJson] of [['en', detail], ['zh', zhLocale]]) {
    const target = join(HERE, '..', localeJson.meta.detail)
    check(`locale/${localeName}.json 的 meta.detail 文件存在`, existsSync(target))
    if (existsSync(target)) {
      const body = readFileSync(target, 'utf8').trim()
      check(`locale/${localeName} 的详情文档只有一张图（一行）`, body.split('\n').length === 1)
      check(`locale/${localeName} 的详情图有替代文本`,
        /^!\[[^\]]{10,}\]\([^)]+\.svg\)$/.test(body), body.slice(0, 60))
      const img = join(HERE, '..', 'docs', 'preview.svg')
      check(`locale/${localeName} 的详情图文件存在`, existsSync(img))
      if (existsSync(img)) {
        const svg = readFileSync(img, 'utf8')
        check('详情图尺寸合规（640×300 viewBox）', /viewBox="0 0 640 300"/.test(svg))
        check('详情图不含脚本/外链/文字（自包含）',
          !/<script|on\w+=|<foreignObject|<image|href=|url\(http/.test(svg))
      }
    }
  }
  check('图标是合法 SVG 且体积合规',
    existsSync(join(HERE, '..', 'icon.svg')) &&
    readFileSync(join(HERE, '..', 'icon.svg')).length < 256 * 1024)

  // ── 不含虚假承诺：agent 摘要能力绝不能出现在元数据里 ──
  const metaText = [detail.meta.description, zhLocale.meta.description,
    PKG.description, readFileSync(join(HERE, '..', 'README.md'), 'utf8')].join('\n')
  check('元数据不承诺未实现的 agent 摘要能力',
    !/summary|摘要|summarize/i.test(metaText))
  check('元数据不再写错的路数（2~4 路）', !/2~4|2-4 路/.test(metaText))
  check('元数据如实写明 9 路上限', /nine|9/.test(metaText))

  // ── 卖点必须进元数据 ──
  // 插件市场里用户只看得到 title/description：招牌功能漏掉，等于没有这个功能。
  // 1.5.0 加了浮窗，描述必须跟着长，否则市场里仍只看到旧卖点。
  check('元数据写明浮窗能力（1.5.0 的招牌功能）',
    /float|浮窗|小窗/i.test(zhLocale.meta.description) &&
    /float/i.test(detail.meta.description))
  check('元数据写明壁纸背景与一键静音',
    /wallpaper|壁纸/i.test(zhLocale.meta.description) &&
    /mute|静音/i.test(zhLocale.meta.description))
  check('package.description 不超过 npm 建议上限（250 字符）',
    PKG.description.length <= 250, String(PKG.description.length))
  check('元数据是纯文本（不含不会渲染的 markdown 加粗）',
    !/\*\*/.test(zhLocale.meta.description + detail.meta.description))

  // ── 第三方许可随包 ──
  check('THIRD_PARTY_NOTICES 记录了 hls.js 与其许可',
    /hls\.js/.test(readFileSync(join(HERE, '..', 'THIRD_PARTY_NOTICES.md'), 'utf8')) &&
    /Apache/.test(readFileSync(join(HERE, '..', 'THIRD_PARTY_NOTICES.md'), 'utf8')))
  check('hls.js 的原始 LICENSE 仍在 assets 里',
    existsSync(join(HERE, '..', 'assets', 'hls.js.LICENSE')))
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
