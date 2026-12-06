/**
 * dsh-bili-live · 焦点解析（纯函数）
 *
 * 这个文件曾经是整套「自动导播台」——弹幕热度排序、迟滞、冷却、预热、接管窗口。
 * 那一版被用户否掉了：规则要用户先理解"它凭什么切"，而真实需求只是
 * "我现在只想听第 2 路"。声音现在完全由用户控制（见 client.js 的 Solo），
 * 自动决策那一套已经删干净。
 *
 * 留下的只有一件事：**把"用户焦点"可靠地解析成房间号**。
 * 它是 bug 1 的修法，而且仍然值得单独成文件 + 单独自检 ——
 * 因为这个解析错了不会有任何报错，只会让下游读到错的房间。
 */

/**
 * 把客户端送来的"当前焦点"解析成房间号。
 *
 * ★ 客户端持有的焦点是**格 id**（`c1`/`c2`…），不是房间号。这两个很容易被
 *   当成一个参数传来传去：
 *     - 传给 `resolveAnchor` 却当成房间号用 → 永远匹配不上，静默退化成
 *       "第一格"或"最热闹那路"，用户的焦点形同虚设（这就是 bug 1）；
 *     - 传给模型工具却当房间号展示 → 模型看到 `c2` 会以为是直播间号。
 *   所以这里两种形态都认，统一转成房间号；认不出就返回空串（= 没有焦点）。
 *
 * @param {Array} cells 面板格子 `[{ id, roomId }]`
 * @param {string} raw 格 id 或房间号
 * @returns {string} 房间号；无法解析时为空串
 */
export function resolveAnchor(cells, raw) {
  const value = String(raw || '').trim()
  if (!value) return ''
  const list = Array.isArray(cells) ? cells : []
  // 先按格 id 找（正常路径：客户端上报的就是 id）
  const byId = list.find((cell) => cell && String(cell.id || '') === value)
  if (byId) return String(byId.roomId || '')
  // 再按房间号找（模型工具、自检、以及"前端已经把 id 换成了房间号"的情况）
  return list.some((cell) => cell && String(cell.roomId || '') === value) ? value : ''
}
