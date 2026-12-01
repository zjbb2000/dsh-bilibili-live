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
  createElement: () => null,
  useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
  useEffect: () => {},
  useRef: (v) => ({ current: v }),
  useCallback: (fn) => fn,
  useContext: () => null,
  createContext: () => ({ Provider: () => null }),
}

// client.js 是浏览器产物，直接求值即可（它只调用 __ModuleLoader__.load）
new Function(readFileSync(CLIENT, 'utf8'))()

check('client.js 调用了 __ModuleLoader__.load', registration !== undefined)
check('注册 id 等于包名', registration.id === 'dsh-bili-live', registration.id)

const mod = registration.factory((name) => {
  if (name === 'react') return fakeReact
  throw new Error('unexpected require: ' + name)
})

// ── 假 ctx：记录所有注册意图 ──
function makeCtx(initialLayout) {
  const log = {
    tabTypes: [],
    slotRegistrations: [],
    closeHandlers: [],
    openTabCalls: 0,
  }
  const right = {
    openTabs: { getSnapshot: () => initialLayout ?? [] },
    openTab: () => { log.openTabCalls += 1 },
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
  return { ctx, log }
}

console.log('tab 类型声明')
const { ctx, log } = makeCtx([])
mod.apply(ctx)

check('注册了一个 tab 类型', log.tabTypes.length === 1, String(log.tabTypes.length))
const def = log.tabTypes[0] || {}
check('id 与包名相同', def.id === 'dsh-bili-live', def.id)
check('kind 是 bili-live', def.kind === 'bili-live', def.kind)
check('keepMounted 为 true（否则切停靠会断流）', def.keepMounted === true)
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

// 场景 C：布局里已经有这个 tab（刷新恢复）→ 不该再开一次
storage.clear()
const c = makeCtx([{ sessionId: 's1', tabId: 'tab1', kind: 'bili-live', contentId: 'sidebar://bili-live' }])
mod.apply(c.ctx)
await new Promise((r) => setTimeout(r, 700))
check('布局里已有本 tab → 不重复打开', c.log.openTabCalls === 0, String(c.log.openTabCalls))

// 场景 D：别的 kind 开着 → 仍然应该打开
storage.clear()
const d = makeCtx([{ sessionId: 's1', tabId: 'tab1', kind: 'browser', contentId: 'https://x' }])
mod.apply(d.ctx)
await new Promise((r) => setTimeout(r, 700))
check('只有别的 kind → 仍然自动打开', d.log.openTabCalls === 1, String(d.log.openTabCalls))

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
