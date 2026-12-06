/**
 * 自检：导播台（`director.js`，纯函数）
 *
 *   node dev/selfcheck-director.mjs
 *
 * 这一层是「9 路同开时该听哪一路」的全部判断逻辑。它算错的表现是**声音乱跳**，
 * 靠人眼看是发现不了的 —— 所以每一条规则都要在这里单独钉住。
 *
 * 之所以能这样测，是因为 M6 把它从 `apply()` 的闭包里抽了出来：
 * 上一版写在闭包里的写法只能"起一个真 hub 再灌数据"，而自检读到的是插件自己的
 * hub，测了个寂寞（那条断言当时是绿的，功能却是坏的）。
 */

import { DIRECTOR, decideDirector, resolveAnchor } from '../director.js'

let failed = 0
function check(name, condition, detail) {
  if (condition) {
    console.log('  ✓ ' + name)
    return
  }
  failed += 1
  console.log('  ✗ ' + name + (detail === undefined ? '' : ' → ' + detail))
}

/** 造一份热度读数；不传就是"没连上"（null）。 */
function heat(perSecond, total = 100) {
  return { perSecond, perMinute: perSecond * 60, idleSec: 1, peak: perSecond, total }
}

/** 造一个 map 形式的 heatOf。 */
function heatMap(table) {
  return (roomId) => (Object.prototype.hasOwnProperty.call(table, roomId) ? table[roomId] : null)
}

const cells = [
  { id: 'c1', roomId: '111', label: '甲' },
  { id: 'c2', roomId: '222', label: '乙' },
  { id: 'c3', roomId: '333', label: '丙' },
]

console.log('预热：未知 ≠ 冷（这条错了，每开一格声音就会被切走）')
{
  const only = decideDirector(cells.slice(0, 2), {
    heatOf: heatMap({ 111: heat(2), 222: null }),
    anchor: 'c1',
  })
  check('只有一路有数据时 hold（不是 cut）', only.action === 'hold', JSON.stringify(only))
  check('hold 时 cutTo 为 null', only.cutTo === null)

  const none = decideDirector(cells, { heatOf: heatMap({}), anchor: 'c1' })
  check('一路数据都没有时 hold', none.action === 'hold')
  // 有锚点时先报"焦点那一路还没数据"——对用户来说这比"都没热身"更具体
  check('hold 的理由指向焦点那一路', /焦点/.test(none.reason), none.reason)

  // 没有锚点（模型工具、或面板刚开）时不该说"焦点"——用户根本没在看哪一路
  const nobody = decideDirector(cells, { heatOf: heatMap({}) })
  check('无锚点时不提"焦点"', !/焦点/.test(nobody.reason), nobody.reason)
  check('无锚点时退到"第一格"', /第一格/.test(nobody.reason), nobody.reason)

  // 数据存在但还没攒够 WARMUP_COUNT 条 → 仍算未知
  const cold = decideDirector(cells.slice(0, 2), {
    heatOf: heatMap({ 111: heat(3), 222: heat(0, 3) }),
    anchor: 'c1',
  })
  check('没攒够 ' + DIRECTOR.WARMUP_COUNT + ' 条的格子不参与比较', cold.action === 'hold', JSON.stringify(cold))
}

console.log('正常跟播：热点路该被推上来')
{
  const r = decideDirector(cells, {
    heatOf: heatMap({ 111: heat(0.5), 222: heat(9), 333: heat(0.2) }),
    anchor: 'c1',
  })
  check('焦点在冷门路 → cut', r.action === 'cut', JSON.stringify(r))
  check('cut 到最热闹的那一路', r.cutTo === '222', r.cutTo)
  check('理由里带了两边的读数（能解释给用户听）',
    /9/.test(r.reason) && /0\.5/.test(r.reason), r.reason)
  check('ranking 按热度降序', r.ranking.map((x) => x.roomId).join(',') === '222,111,333',
    r.ranking.map((x) => x.roomId).join(','))
}

console.log('迟滞：领先不够就不折腾（防止声音在两路之间闪）')
{
  // 当前 111 = 3 条/秒，候选 222 = 4 条/秒。4 < 3*1.6=4.8 → 不切
  const r = decideDirector(cells.slice(0, 2), {
    heatOf: heatMap({ 111: heat(3), 222: heat(4) }),
    anchor: 'c1',
  })
  check('领先幅度不够时 keep', r.action === 'keep', JSON.stringify(r))
  check('keep 时停在当前那一路', r.cutTo === '111', r.cutTo)

  // 刚好过线：3 * 1.6 = 4.8 → 5 条/秒该切
  const r2 = decideDirector(cells.slice(0, 2), {
    heatOf: heatMap({ 111: heat(3), 222: heat(5) }),
    anchor: 'c1',
  })
  check('超过 ' + DIRECTOR.SWITCH_RATIO + ' 倍就切', r2.action === 'cut' && r2.cutTo === '222', JSON.stringify(r2))
}

console.log('冷场下限：当前那路本来就很热时，不因为"别人更热一点"而打断')
{
  // 当前 111 = 20 条/秒（很热），候选 222 = 25 条/秒。25 < 20*1.6 → 不切
  const r = decideDirector(cells.slice(0, 2), {
    heatOf: heatMap({ 111: heat(20), 222: heat(25) }),
    anchor: 'c1',
  })
  check('当前那路很热时，领先 25% 不足以打断', r.action === 'keep', JSON.stringify(r))

  // 当前那路彻底冷场（0.1 条/秒），候选只要超过 IDLE_PER_SECOND*1.6 就该切
  const r2 = decideDirector(cells.slice(0, 2), {
    heatOf: heatMap({ 111: heat(0.1), 222: heat(1) }),
    anchor: 'c1',
  })
  check('当前那路冷场时，1 条/秒就够切走', r2.action === 'cut' && r2.cutTo === '222', JSON.stringify(r2))
}

console.log('冷却：刚切过就不再切')
{
  const r = decideDirector(cells, {
    heatOf: heatMap({ 111: heat(0.1), 222: heat(9), 333: heat(8) }),
    anchor: 'c1',
    now: 1000000,
    lastCutAt: 1000000 - 5000,   // 5 秒前切过
  })
  check('冷却期内 hold', r.action === 'hold', JSON.stringify(r))
  check('冷却理由说得出"刚切过"', /刚切过/.test(r.reason), r.reason)
  check('冷却期过后恢复判断',
    decideDirector(cells, {
      heatOf: heatMap({ 111: heat(0.1), 222: heat(9), 333: heat(8) }),
      anchor: 'c1',
      now: 1000000,
      lastCutAt: 1000000 - DIRECTOR.COOLDOWN_MS - 1,
    }).action === 'cut')
}

console.log('锚点：格 id 与房间号都认（曾经混用导致焦点形同虚设）')
{
  check('格 id → 房间号', resolveAnchor(cells, 'c2') === '222', resolveAnchor(cells, 'c2'))
  check('房间号原样返回', resolveAnchor(cells, '222') === '222')
  check('不认识的锚点返回空串', resolveAnchor(cells, 'c9') === '' && resolveAnchor(cells, '') === '')
  check('空单元格表不炸', resolveAnchor(null, 'c1') === '' && resolveAnchor(undefined, '222') === '')

  // 关键行为：焦点在冷门那一路（用格 id 指定）
  const r = decideDirector(cells, {
    heatOf: heatMap({ 111: heat(9), 222: heat(0.2), 333: heat(0.1) }),
    anchor: 'c2',   // ← 格 id，不是房间号
  })
  check('用格 id 做焦点时，认得出"当前是冷门那一路"', r.action === 'cut', JSON.stringify(r))
  check('切向最热闹的 111', r.cutTo === '111', r.cutTo)

  // 焦点已经是最热闹 → 不该再切
  const r2 = decideDirector(cells, {
    heatOf: heatMap({ 111: heat(9), 222: heat(0.2), 333: heat(0.1) }),
    anchor: 'c1',
  })
  check('焦点已经是最热闹时 keep', r2.action === 'keep', JSON.stringify(r2))
}

console.log('焦点那一路没有数据时，不拿别人替它比')
{
  const r = decideDirector(cells.slice(0, 2), {
    heatOf: heatMap({ 111: null, 222: heat(9) }),
    anchor: 'c1',
  })
  check('锚点路未知 → hold', r.action === 'hold', JSON.stringify(r))
  check('理由说明是"焦点那路没数据"', /焦点/.test(r.reason), r.reason)
}

console.log('纯函数性质：算决定不能改任何状态')
{
  const table = { 111: heat(0.1), 222: heat(9) }
  const frozen = JSON.stringify({ table, cells })
  const lastCutAt = 0
  decideDirector(cells.slice(0, 2), { heatOf: heatMap(table), anchor: 'c1', lastCutAt })
  check('不改传入的 cells / 热度表', JSON.stringify({ table, cells }) === frozen)
  check('不改 lastCutAt（由调用方记账）', lastCutAt === 0)
  // 同样的输入两次必须得到同样的结论（否则冷却/预热的记账就跑偏了）
  const a = decideDirector(cells, { heatOf: heatMap({ 111: heat(1), 222: heat(2), 333: heat(3) }), anchor: 'c1', now: 5000 })
  const b = decideDirector(cells, { heatOf: heatMap({ 111: heat(1), 222: heat(2), 333: heat(3) }), anchor: 'c1', now: 5000 })
  check('同输入同输出（幂等）', JSON.stringify(a) === JSON.stringify(b))
}

console.log('参数兜底：畸形输入不该抛')
{
  check('cells 不是数组', decideDirector(null, {}).action === 'hold')
  check('没有 heatOf 时全当未知', decideDirector(cells, {}).action === 'hold')
  check('cell 缺 roomId 时被跳过',
    decideDirector([{ id: 'x' }, { id: 'y' }], { heatOf: () => heat(1) }).ranking.length === 0)
  check('heat 缺 total 时按 0 算（不会因此被判成"已知"）',
    decideDirector(cells.slice(0, 2), {
      heatOf: heatMap({ 111: { perSecond: 5 }, 222: { perSecond: 5 } }),
      anchor: 'c1',
    }).action === 'hold')
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
