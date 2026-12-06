/**
 * dsh-bili-live · 导播台（纯逻辑，不碰网络、不碰时间以外的状态）
 *
 * 为什么单独成文件：它是「9 路同开时该听哪一路」这件事的**全部**判断逻辑，
 * 算错了的表现是"声音乱跳"，而靠人眼看是发现不了的 —— 必须能在离线自检里
 * 逐条驱动。上一版把它写在 `apply()` 的闭包里，只有一条路能测：起一个真
 * DanmakuHub 再灌数据，结果自检读到的是插件自己的 hub，测了个寂寞。
 *
 * 这一层只做三件事：
 *   1. 把"哪几路在响"整理成可排序的行；
 *   2. 对行做一次带迟滞/冷却/预热/锚点的比较；
 *   3. 返回一个**能解释给用户听**的结论（每次换台都必须说得出为什么）。
 */

/**
 * 规则参数。全部放在这里，是因为它们都是"手感"而不是"事实"：
 * 换任何一条，用户感受到的是"它太爱动"或"它太迟钝"，而不是功能坏了。
 */
export const DIRECTOR = {
  /**
   * 切换门槛：候选必须比当前那一路高这么多倍才切。
   *
   * 1.6 而不是 1.2：弹幕量在秒级抖动很大，1.2 会让它在两路之间反复横跳，
   * 听感上是"声音在两个主播之间来回闪"，比不切还糟。
   */
  SWITCH_RATIO: 1.6,
  /**
   * 冷场下限：当前这路低于这个"条/秒"时，才算值得被换掉。
   *
   * 0.4 条/秒 ≈ 每分钟 24 条。低于它基本就是"没什么人在说话"，
   * 换走不算打断用户。
   */
  IDLE_PER_SECOND: 0.4,
  /**
   * 预热：这一路累计不到这么多条弹幕时**不参与比较**。
   *
   * 没有它，刚打开的格子（0 条）会被当成"最冷的那一路"，
   * 每开一格导播就立刻把声音切走 —— 用户会以为插件坏了。
   * 这也是把"未知"和"冷"分开的唯一办法。
   */
  WARMUP_COUNT: 5,
  /** 两次自动切换之间至少隔这么久。人眼跟不上更快的跳台。 */
  COOLDOWN_MS: 20000,
}

/**
 * 把客户端送来的"当前焦点"解析成房间号。
 *
 * ★ 客户端持有的焦点是**格 id**（`c1`/`c2`…），不是房间号。这两个很容易被
 *   当成一个参数传来传去，结果是锚点永远匹配不上、导播悄悄退化成
 *   "拿最热闹那一路当当前路" —— 用户的焦点形同虚设，而且没有任何报错。
 *   所以这里两种形态都认，统一转成房间号；认不出就返回空串（= 没有锚点）。
 */
export function resolveAnchor(cells, raw) {
  const value = String(raw || '')
  if (!value) return ''
  const list = Array.isArray(cells) ? cells : []
  const byId = list.find((cell) => cell && cell.id === value)
  if (byId) return String(byId.roomId || '')
  return list.some((cell) => cell && String(cell.roomId || '') === value) ? value : ''
}

/**
 * 算一次导播决定。
 *
 * @param {Array} cells 当前面板里的格子 `[{ id, roomId, label }]`
 * @param {object} options
 * @param {(roomId: string) => object|null} options.heatOf 读某房间的热度，null = 未知
 * @param {string} options.anchor 用户焦点（格 id 或房间号）
 * @param {number} options.now 当前时间
 * @param {number} options.lastCutAt 上次换台的时间（做冷却用）
 * @returns {{action:'keep'|'cut'|'hold', cutTo:string|null, reason:string, ranking:Array}}
 *
 * 三种结论：
 *   - `keep`  当前这路仍然最热闹（或差距不够大）→ 不动；
 *   - `cut`   有候选明显更热闹 → 切到它；
 *   - `hold`  理由不足（刚切过 / 还没热身 / 没有锚点可比）→ 不动。
 *
 * 这里**不修改任何状态**（包括不更新 lastCutAt）：冷却由调用方在真的把
 * 决定交付出去时记账。否则模型只是调工具"看看该听谁"，就会白白吃掉一次换台额度。
 */
export function decideDirector(cells, options = {}) {
  const {
    heatOf = () => null,
    anchor: rawAnchor = '',
    now = Date.now(),
    lastCutAt = 0,
  } = options
  const list = Array.isArray(cells) ? cells : []

  const rows = []
  for (const cell of list) {
    const roomId = String((cell && cell.roomId) || '')
    if (!roomId) continue
    const heat = heatOf(roomId)
    rows.push({
      id: String((cell && cell.id) || ''),
      roomId,
      label: String((cell && cell.label) || ''),
      // 没连上弹幕、或连上还没热身够的格子不参与排序：
      // 它没有数据，不是"冷"，是"未知" —— 两者的处置完全相反。
      known: heat !== null && heat !== undefined && (heat.total || 0) >= DIRECTOR.WARMUP_COUNT,
      score: heat ? heat.perSecond || 0 : 0,
      idleSec: heat ? heat.idleSec : null,
    })
  }
  // 排序是给人看的：不管最后切不切，前端都要能贴出"现在谁最热闹"
  const ranking = rows.slice().sort((a, b) => b.score - a.score)
  const known = rows.filter((row) => row.known)

  // "当前那一路"的判定顺序：显式锚点 → 表格第一格 → 最热闹的一路。
  // 前两个来自用户的操作，最后一个只是兜底 —— 用户手上还有锚点时，
  // 不能让导播自作主张认定"你正在听的是最热闹那路"。
  const anchor = resolveAnchor(list, rawAnchor)
  const current = (anchor && rows.find((row) => row.roomId === anchor))
    || rows.find((row) => row.roomId === String((list[0] && list[0].roomId) || ''))
    || known[0]

  /**
   * ★ 顺序很重要：先判"用户焦点那一路有没有数据"，再判"候选够不够两个"。
   *
   * 反过来的话，焦点路恰好是唯一没热身的那一路时，会得到一句
   * "只有一路收够弹幕" —— 而真相是"你正在看的这路还没说话"。
   * 对用户来说这两句的下一步动作完全不同：前者是等，后者是去看看那一路怎么了。
   */
  if (current && !current.known) {
    return {
      action: 'hold',
      cutTo: null,
      // 只有真的存在用户焦点时才说"焦点那一路"；否则（模型工具、面板刚开）
      // 那句措辞会指向一个用户根本没在看的地方。
      reason: anchor
        ? '焦点那一路还没有弹幕数据，先不拿它比'
        : '第一格那一路还没有弹幕数据，先不拿它比',
      ranking,
    }
  }

  if (known.length < 2) {
    return {
      action: 'hold',
      cutTo: null,
      reason: known.length === 0
        ? '还没有一路收够弹幕（每路至少 ' + DIRECTOR.WARMUP_COUNT + ' 条），先不动'
        : '只有一路收够弹幕，没有可切换的候选',
      ranking,
    }
  }

  if (now - lastCutAt < DIRECTOR.COOLDOWN_MS) {
    return {
      action: 'hold',
      cutTo: null,
      reason: '刚切过一路（' + Math.round((now - lastCutAt) / 1000) + ' 秒前），先让观众跟上',
      ranking,
    }
  }

  const best = ranking.find((row) => row.known) || null
  if (!best || best.roomId === current.roomId) {
    return { action: 'keep', cutTo: current.roomId, reason: current.label || current.roomId, ranking }
  }

  // 迟滞：领先幅度不够就不折腾
  const lead = best.score >= Math.max(current.score, DIRECTOR.IDLE_PER_SECOND) * DIRECTOR.SWITCH_RATIO
  if (!lead) {
    return {
      action: 'keep',
      cutTo: current.roomId,
      reason: '领先幅度不够（' + best.score + ' vs ' + current.score + ' 条/秒），保持不动',
      ranking,
    }
  }

  return {
    action: 'cut',
    cutTo: best.roomId,
    reason: (best.label || best.roomId) + ' 现在 ' + best.score + ' 条/秒，'
      + (current.label || current.roomId) + ' 只有 ' + current.score + ' 条/秒',
    ranking,
  }
}
