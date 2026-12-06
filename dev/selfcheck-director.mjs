/**
 * 自检：焦点解析（`director.js`，纯函数）
 *
 *   node dev/selfcheck-director.mjs
 *
 * 这个文件原本是整套自动导播台，现在只剩焦点解析 —— 但正因为它"错也不报错"，
 * 才必须单独钉死：解析错了，下游读到的房间号就是错的，而界面上什么都不会显示。
 *
 * bug 1 的现场就在这里：客户端持的是格 id（`c1`），上一版把它当房间号比对，
 * 于是永远匹配不上，静默退化成"第一格"。
 */

import { resolveAnchor } from '../director.js'

let failed = 0
function check(name, condition, detail) {
  if (condition) {
    console.log('  ✓ ' + name)
    return
  }
  failed += 1
  console.log('  ✗ ' + name + (detail === undefined ? '' : ' → ' + detail))
}

const cells = [
  { id: 'c1', roomId: '111', label: '甲' },
  { id: 'c2', roomId: '222', label: '乙' },
  { id: 'c3', roomId: '', label: '空格' },
]

console.log('bug 1：格 id 必须能解析成房间号')
{
  check('格 id → 房间号', resolveAnchor(cells, 'c2') === '222', resolveAnchor(cells, 'c2'))
  check('另一格也对', resolveAnchor(cells, 'c1') === '111' && resolveAnchor(cells, 'c3') === '')
  check('这曾经是 bug：传 c2 得到空串就说明又退化了', resolveAnchor(cells, 'c2') !== '')
}

console.log('房间号形态也认（模型工具、自检、前端换过形态时都走这条）')
{
  check('房间号原样返回', resolveAnchor(cells, '222') === '222')
  check('不存在的房间号返回空串', resolveAnchor(cells, '999') === '')
}

console.log('兜底：畸形输入不抛，且明确表示"没有焦点"')
{
  check('空串', resolveAnchor(cells, '') === '')
  check('null / undefined', resolveAnchor(cells, null) === '' && resolveAnchor(cells, undefined) === '')
  check('前后空格被忽略', resolveAnchor(cells, '  c2  ') === '222')
  check('cells 不是数组', resolveAnchor(null, 'c1') === '' && resolveAnchor(undefined, '222') === '')
  check('cells 里有 null 成员', resolveAnchor([null, { id: 'c9', roomId: '9' }], 'c9') === '9')
  check('格子缺 roomId 字段', resolveAnchor([{ id: 'c1' }], 'c1') === '')
  check('数字型 id 也能匹配（String 化后比较）', resolveAnchor([{ id: 1, roomId: '7' }], '1') === '7')
}

console.log('优先级：格 id 先于房间号')
{
  // 极端但合法：某格的 id 恰好等于另一格的房间号
  const tricky = [{ id: '111', roomId: '333' }, { id: 'c2', roomId: '111' }]
  check('按格 id 优先（id 命中就不再看房间号）', resolveAnchor(tricky, '111') === '333',
    resolveAnchor(tricky, '111'))
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
