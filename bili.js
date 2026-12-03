/**
 * dsh-bili-live · B 站接口层（纯函数 + fetch，不依赖 Cordis）
 *
 * 独立成模块的理由：取流与清单重写是本项目最容易随 B 站风控变化的部分，
 * 单独文件便于直接跑自检、也便于快速修补。弹幕协议（WBI / 二进制包）同理。
 *
 * 2026-12-01 实测固定的事实：
 *   - app-room 缺 device_name 直接 -400；
 *   - codec=1 走 app-room 能得到 hevc，codec=2 能得到 av1，但都只有 HLS；
 *   - 未登录时无论哪条通道 current_qn 都是 250，accept_qn 仍列 10000 —— 所以实际画质只认 current_qn；
 *   - HLS 清单里分片是相对地址；分片不带签名也能取到，清单本身不带签名一定 403。
 *   - 弹幕：getDanmuInfo 必须 WBI 签名 + buvid3（否则 -352）；认证包 op=7、心跳 op=2；
 *     服务端在 AUTH_REPLY(op=8, code=0) 之后才推业务包；业务包 op=5，ver=3 为 brotli。
 */

import { createHash } from 'node:crypto'
import { brotliDecompressSync, inflateSync } from 'node:zlib'

/** 桌面 Chrome UA。 */
export const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

/** App UA：app-room 通道与它的 CDN。 */
export const APP_UA =
  'Mozilla/5.0 BiliDroid/6.25.0 (bbcallen@gmail.com) os/android model/MuMu ' +
  'up_version/6250300 mobi_app/android build/6250300 channel/master innerVer/6250300 osVer/13 network/2'

/** 画质档位名称。 */
export const QN_LABEL = {
  30000: '杜比',
  20000: '4K',
  15000: '2K',
  10000: '原画',
  400: '蓝光',
  250: '超清',
  150: '高清',
  80: '流畅',
}

/** 平台可选的编码（0=AVC 1=HEVC 2=AV1）。AVC 是全平台基线。 */
export const CODEC_IDS = [0, 1, 2]

/**
 * 请求头是流地址的一部分，必须随通道走，不能统一注入。
 * 实测：web 通道必须带 Referer；app-room 通道若带 Referer 在部分 CDN 上会被 403。
 */
export const CHANNELS = {
  app: { ua: APP_UA, referer: undefined },
  web: { ua: BROWSER_UA, referer: 'https://live.bilibili.com/' },
}

/** 通道名归一化。 */
export function channelName(value) {
  return value === 'app' ? 'app' : 'web'
}

/** 按通道生成请求头。 */
export function channelHeaders(channel, extra) {
  const spec = CHANNELS[channelName(channel)]
  const headers = { 'User-Agent': spec.ua, ...extra }
  if (spec.referer) headers.Referer = spec.referer
  return headers
}

/**
 * 域白名单：只放行 B 站自家 CDN。
 *
 * **`*.smtcdns.net` 必须在内。** 实测：app-room 的 HLS 入口约 30% 的次数返回的是
 * **主清单（master playlist）**，它的子清单指向 `<hash>.v.smtcdns.net`（B 站自建 CDN 域），
 * 不在这个白名单里就会 502 —— 表现是"有时能播、有时取流成功却黑屏"。
 * 白名单收紧到只认 B 站域名，但不认具体某一个 CDN 家族。
 */
export function hostAllowed(hostname) {
  const h = String(hostname || '').toLowerCase()
  return h === 'bilibili.com' ||
    h.endsWith('.bilibili.com') ||
    h.endsWith('.bilivideo.com') ||
    h.endsWith('.smtcdns.net')
}

/** 官方房间信息。 */
export async function fetchRoomInfo(roomId) {
  const res = await fetch('https://api.live.bilibili.com/room/v1/Room/get_info?room_id=' + roomId, {
    headers: channelHeaders('web'),
    signal: AbortSignal.timeout(12000),
  })
  const body = await res.json()
  if (body.code !== 0) throw new Error(body.message || 'code=' + body.code)
  return body.data
}

/** 把接口返回的 playurl 结构展平成候选流列表。 */
function flatten(playurl) {
  const out = []
  for (const stream of playurl.stream || []) {
    for (const format of stream.format || []) {
      for (const codec of format.codec || []) {
        const urls = codec.url_info || []
        if (urls.length === 0) continue
        out.push({
          protocol: stream.protocol_name,
          format: format.format_name,
          codec: codec.codec_name,
          currentQn: Number(codec.current_qn) || 0,
          acceptQn: codec.accept_qn || [],
          url: urls[0].host + codec.base_url + urls[0].extra,
          videoCodecs: (codec.video_codecs && codec.video_codecs.base) || '',
          media: codec.media_info
            ? { width: codec.media_info.width, height: codec.media_info.height }
            : null,
        })
      }
    }
  }
  return out
}

/**
 * app-room 通道：尊重 qn，HEVC / AV1 只有这条路。
 *
 * M3：传入 cred（登录 cookie）时带上，未登录时最高 250，
 * 登录后才可能拿到 10000 原画。cred 是可选参数，不传时行为与 M1 完全一致。
 */
export async function fetchAppRoom(roomId, qn, codec, cred) {
  const qs = new URLSearchParams({
    appkey: 'iVGUTjsxvpLeuDCf',
    build: '6250300',
    platform: 'android',
    mobi_app: 'android',
    device: 'android',
    // ★ 缺这个字段接口直接 -400，不是可选参数
    device_name: 'MuMu',
    codec: String(codec),
    protocol: '0,1',
    format: '0,2',
    qn: String(qn),
    room_id: roomId,
  })
  const headers = { 'User-Agent': APP_UA }
  const cookie = cred ? cookieHeader(cred) : ''
  if (cookie) headers.Cookie = cookie
  const res = await fetch(
    'https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?' + qs.toString(),
    { headers, signal: AbortSignal.timeout(12000) },
  )
  const body = await res.json()
  if (body.code !== 0) throw new Error('code=' + body.code + ' ' + (body.message || ''))
  const playurl = body.data && body.data.playurl_info && body.data.playurl_info.playurl
  if (!playurl) throw new Error('缺少 playurl_info')
  return flatten(playurl)
}

/** web 通道：兜底，只有 AVC，未登录固定 250。 */
export async function fetchWebRoom(roomId, qn, cred) {
  const qs = new URLSearchParams({
    room_id: roomId,
    protocol: '0,1',
    format: '0,1,2',
    codec: '0',
    qn: String(qn),
    platform: 'web',
    ptype: '8',
    dolby: '5',
    panorama: '1',
  })
  const headers = channelHeaders('web')
  const cookie = cred ? cookieHeader(cred) : ''
  if (cookie) headers.Cookie = cookie
  const res = await fetch(
    'https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?' + qs.toString(),
    { headers, signal: AbortSignal.timeout(12000) },
  )
  const body = await res.json()
  if (body.code !== 0) throw new Error('code=' + body.code + ' ' + (body.message || ''))
  const playurl = body.data && body.data.playurl_info && body.data.playurl_info.playurl
  if (!playurl) throw new Error('缺少 playurl_info')
  return flatten(playurl)
}

/**
 * 封装优先级：fMP4(HLS) 全平台基线 > MPEG-TS(HLS) > FLV（需 mpegts.js，M1 未接）。
 * FLV 容器装不下 HEVC，所以选了 HEVC 就只能落 HLS。
 */
const FORMAT_RANK = { fmp4: 0, ts: 1, flv: 9 }

/** 从候选里挑一条可播的。 */
export function pickStream(candidates) {
  let best = null
  for (const candidate of candidates) {
    const rank = FORMAT_RANK[candidate.format] === undefined ? 9 : FORMAT_RANK[candidate.format]
    if (best !== null && rank >= best.rank) continue
    best = { ...candidate, rank }
  }
  return best
}

/**
 * 完整取流：app-room → 失败退回 web。
 * @returns {{stream: object, channel: string, notes: string[]}}
 */
export async function resolveStream(roomId, qn, codec, cred) {
  const notes = []
  // M3：登录态下 web v2 通道明确接受 SESSDATA，是拿原画（current_qn=10000）
  // 的最稳路径；app-room 用 App UA + web cookie 的组合未验证，登录时仅作兜底。
  // 未登录时保持 M1 的顺序（app-room 优先，尊重 qn / HEVC / AV1）。
  const loggedIn = Boolean(cred && hasLoginCookies(cred))
  const attempts = loggedIn
    ? [['web', () => fetchWebRoom(roomId, qn, cred)], ['app', () => fetchAppRoom(roomId, qn, codec, cred)]]
    : [['app', () => fetchAppRoom(roomId, qn, codec, cred)], ['web', () => fetchWebRoom(roomId, qn, cred)]]

  for (const [channel, run] of attempts) {
    try {
      const candidates = await run()
      const picked = pickStream(candidates)
      if (picked) return { stream: picked, channel, notes }
      notes.push(channel + ' 通道没有可用地址')
    } catch (e) {
      notes.push(channel + ' 失败：' + String((e && e.message) || e))
    }
  }
  const error = new Error('取流失败：' + notes.join(' / '))
  error.notes = notes
  throw error
}

/**
 * 改写 HLS 清单：把分片 / 子清单 / 初始化分片地址换成经本机代理的绝对地址。
 * 清单自身地址带签名，分片地址是相对的，浏览器直接解析会指向上游 CDN（跨域且拿不到头），
 * 所以必须在这里统一换成代理地址。
 *
 * **主清单也要能处理**：app-room 的入口有时返回 master playlist，
 * 里面是一行 `#EXT-X-STREAM-INF:` + 一行子清单地址（绝对 URL，指向另一个 CDN 域）。
 * 改写后子清单同样走 /hls，于是下一层继续被改写 —— 不需要在 Host 侧预先拆解层级。
 */
export function rewriteManifest(text, baseUrl, wrap) {
  const base = new URL(baseUrl)
  const map = (raw, kind) => {
    let abs
    try {
      abs = new URL(raw, base).href
    } catch {
      return raw
    }
    if (!hostAllowed(new URL(abs).hostname)) return raw
    return wrap(abs, kind)
  }
  const out = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    if (line.startsWith('#')) {
      // 初始化分片也走代理，否则 fMP4 起不来
      out.push(
        line.startsWith('#EXT-X-MAP:')
          ? line.replace(/URI="([^"]*)"/, (_m, uri) => `URI="${map(uri, 'media')}"`)
          : line,
      )
      continue
    }
    out.push(map(line, line.includes('.m3u8') ? 'hls' : 'media'))
  }
  return out.join('\n') + '\n'
}

/** 拉上游媒体，跟随重定向后重新做白名单校验。 */
export async function fetchUpstream(targetUrl, channel, range) {
  let parsed
  try {
    parsed = new URL(targetUrl)
  } catch {
    throw new Error('地址非法')
  }
  if (!hostAllowed(parsed.hostname)) throw new Error('域名不在白名单内：' + parsed.hostname)
  const res = await fetch(targetUrl, {
    headers: channelHeaders(channel, range ? { Range: range } : {}),
    redirect: 'follow',
    signal: AbortSignal.timeout(20000),
  })
  if (res.url) {
    const finalUrl = new URL(res.url)
    if (!hostAllowed(finalUrl.hostname)) throw new Error('重定向目标不在白名单内：' + finalUrl.hostname)
  }
  return res
}

// ───────────────────────────── M2 · 弹幕协议层 ─────────────────────────────
//
// 这一层全部是纯函数（除了显式标 `fetch` 的那几个），自检脚本可以直接驱动。
// 弹幕协议比取流复杂得多：WBI 签名、16 字节二进制包头、两种压缩、心跳时序。
// 按 M1 的教训，**协议必须先在自检里全绿，再接 UI**（§7.3）。

/**
 * WBI 的 32 项重排表。B 站前端把它写死在 JS 里，半年不动一次。
 * 服务端的 img_key/sub_key 会轮换，但重排表不会。
 */
export const WBI_MIXIN_TABLE = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
]

/** 从 wbi 图片 URL 里取文件名（去掉目录与扩展名）。 */
export function wbiKeyFromUrl(url) {
  const name = String(url || '').split('/').pop() || ''
  return name.split('.')[0] || ''
}

/**
 * 由 imgKey/subKey 算 mixin_key：拼接后按重排表取前 32 位。
 * @param {string} imgKey
 * @param {string} subKey
 */
export function mixinKey(imgKey, subKey) {
  const raw = String(imgKey || '') + String(subKey || '')
  let key = ''
  for (const index of WBI_MIXIN_TABLE.slice(0, 32)) {
    const ch = raw[index]
    if (ch !== undefined) key += ch
  }
  return key
}

/**
 * WBI 签名。
 *
 * 三条容易写错的地方，逐条钉在自检里：
 *   1. 参数按 **key 升序**排列（不是插入顺序）；
 *   2. 值里的 `!'()*` 要**过滤掉**，而不是编码；
 *   3. 参与 MD5 的是 `k=v&k=v` + mixin_key，**`&` 已经被编码换过**，
 *      且 wts 也参与、也排序。
 *
 * @param {Record<string, string|number>} params
 * @param {string} key mixin_key
 * @param {number} [wts] 秒级时间戳；测试里传固定值
 * @returns {{w_rid: string, wts: number, query: string}}
 */
export function signWbi(params, key, wts) {
  const stamp = Number.isFinite(wts) ? Number(wts) : Math.floor(Date.now() / 1000)
  const all = { ...params, wts: stamp }
  const sorted = Object.keys(all).sort()
  const pairs = sorted.map((name) => {
    const value = String(all[name]).replace(/[!'()*]/g, '')
    return encodeURIComponent(name) + '=' + encodeURIComponent(value)
  })
  const query = pairs.join('&')
  const w_rid = createHash('md5').update(query + key).digest('hex')
  return { w_rid, wts: stamp, query }
}

/** 弹幕用的桌面 UA。token 与 UA 有绑定，取 token 和连 WS 必须同一个 UA。 */
export const DANMAKU_UA = BROWSER_UA

/**
 * 拿一对 buvid（`b_3` / `b_4`）。
 *
 * 无 buvid3 时 `getDanmuInfo` 与心跳都会被风控；实测 `finger/spi` 无需登录即可取。
 * @returns {Promise<{buvid3: string, buvid4: string}>}
 */
export async function fetchBuvid() {
  const res = await fetch('https://api.bilibili.com/x/frontend/finger/spi', {
    headers: { 'User-Agent': DANMAKU_UA },
    signal: AbortSignal.timeout(12000),
  })
  const body = await res.json()
  if (body.code !== 0 || !body.data) throw new Error('取 buvid 失败：code=' + body.code)
  return { buvid3: String(body.data.b_3 || ''), buvid4: String(body.data.b_4 || '') }
}

/**
 * 取 WBI 的两个 key。
 *
 * `nav` 未登录时返回 `code=-101`，但 **`data.wbi_img` 照样有值** ——
 * 这正是最容易被"code 不等于 0 就抛错"写死的地方：未登录也要能签名。
 * @returns {Promise<{imgKey: string, subKey: string}>}
 */
export async function fetchWbiKeys(cookie) {
  const res = await fetch('https://api.bilibili.com/x/web-interface/nav', {
    headers: {
      'User-Agent': DANMAKU_UA,
      Referer: 'https://live.bilibili.com/',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    signal: AbortSignal.timeout(12000),
  })
  const body = await res.json()
  const wbi = body && body.data && body.data.wbi_img
  if (!wbi || !wbi.img_url || !wbi.sub_url) {
    throw new Error('取 WBI key 失败：' + (body.message || 'code=' + body.code))
  }
  return { imgKey: wbiKeyFromUrl(wbi.img_url), subKey: wbiKeyFromUrl(wbi.sub_url) }
}

/**
 * `getDanmuInfo`：拿弹幕网关地址与 token。
 *
 * **必须 WBI 签名**，否则 -352。未登录也会给 token（只是 uid 字段是 0），
 * 所以未登录也能收弹幕，只是互动信息被脱敏（昵称 `*`）。
 *
 * @param {string} roomId 真实房间号
 * @param {{imgKey?: string, subKey?: string, cookie?: string, buvid3?: string}} opts
 * @returns {Promise<{token: string, hosts: {host: string, wssPort: number, wsPort: number, port: number}[]}>}
 */
export async function fetchDanmuInfo(roomId, opts = {}) {
  let { imgKey, subKey } = opts
  if (!imgKey || !subKey) {
    const keys = await fetchWbiKeys(opts.cookie)
    imgKey = keys.imgKey
    subKey = keys.subKey
  }
  const signed = signWbi({ id: String(roomId), type: '0' }, mixinKey(imgKey, subKey))
  const headers = {
    'User-Agent': DANMAKU_UA,
    Referer: 'https://live.bilibili.com/' + roomId,
  }
  const cookies = []
  if (opts.cookie) cookies.push(opts.cookie)
  if (opts.buvid3) cookies.push('buvid3=' + opts.buvid3)
  if (cookies.length) headers.Cookie = cookies.join('; ')

  const res = await fetch(
    'https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?' +
      signed.query + '&w_rid=' + signed.w_rid,
    { headers, signal: AbortSignal.timeout(12000) },
  )
  const body = await res.json()
  if (body.code !== 0) {
    throw new Error('getDanmuInfo 失败：code=' + body.code + ' ' + (body.message || ''))
  }
  const list = (body.data && body.data.host_list) || []
  const hosts = list.map((row) => ({
    host: String(row.host),
    wssPort: Number(row.wss_port) || 443,
    port: Number(row.port) || 2243,
    wsPort: Number(row.ws_port) || 2244,
  }))
  if (hosts.length === 0) {
    // 兜底：接口偶发返回空列表时用官方广播域名，不至于整个弹幕不可用
    hosts.push({ host: 'broadcastlv.chat.bilibili.com', wssPort: 443, port: 2243, wsPort: 2244 })
  }
  return { token: String((body.data && body.data.token) || ''), hosts }
}

// ── 二进制封包 ──

/** 包操作码（`go-common/.../broadcast/model/operation.go`）。 */
export const OP = {
  HANDSHAKE: 0,
  HANDSHAKE_REPLY: 1,
  HEARTBEAT: 2,
  HEARTBEAT_REPLY: 3,
  SEND_MSG: 4,
  SEND_MSG_REPLY: 5,
  DISCONNECT_REPLY: 6,
  AUTH: 7,
  AUTH_REPLY: 8,
}

/** 包体压缩协议版本。 */
export const PROTOVER = { NORMAL: 0, HEARTBEAT: 1, DEFLATE: 2, BROTLI: 3 }

/** 包头固定 16 字节：总长(u32) / 头长(u16) / 版本(u16) / 操作码(u32) / 序列号(u32)。 */
export const HEADER_SIZE = 16

/**
 * 组一个客户端包。
 *
 * 客户端发出的包一律 `ver=1`（普通 JSON），`seq=1`。
 * 注意「总长」包含头自身，写错会长短差 16 字节，服务端静默不认。
 *
 * @param {object|string|Uint8Array} payload
 * @param {number} operation
 * @returns {Buffer}
 */
export function encodePacket(payload, operation) {
  const body = payload instanceof Uint8Array
    ? Buffer.from(payload)
    : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload ?? {}), 'utf8')
  const header = Buffer.alloc(HEADER_SIZE)
  header.writeUInt32BE(HEADER_SIZE + body.length, 0)
  header.writeUInt16BE(HEADER_SIZE, 4)
  header.writeUInt16BE(1, 6)
  header.writeUInt32BE(operation >>> 0, 8)
  header.writeUInt32BE(1, 12)
  return Buffer.concat([header, body])
}

/** 认证包（op=7）：protover 3 = 服务端用 brotli 压缩业务包。 */
export function encodeAuth({ roomId, token, uid = 0, buvid3 = '' }) {
  const payload = {
    uid: Number(uid) || 0,
    roomid: Number(roomId),
    protover: PROTOVER.BROTLI,
    platform: 'web',
    type: 2,
  }
  if (buvid3) payload.buvid = buvid3
  if (token) payload.key = token
  return encodePacket(payload, OP.AUTH)
}

/** 心跳包（op=2）：30s 一次，60s 不发会被踢。 */
export function encodeHeartbeat() {
  return encodePacket({}, OP.HEARTBEAT)
}

/**
 * 拆包 + 解压 + 递归。
 *
 * 一次 WebSocket 消息里可能有多层：
 *   - 顶层是若干完整包首尾相接（`op=5`），要按 `pack_len` 逐段切；
 *   - `ver=2/3` 的包体解压后**又是完整的包序列**，要递归；
 *   - `ver=0` 的包体才是 JSON；
 *   - `op=3`（心跳回复）的包体前 4 字节是 u32 人气值。
 *
 * 任何一段坏掉都只丢那一段，不能让整条连接崩掉 —— 直播场景里
 * 半截包是常态（TCP 断开时尤其）。
 *
 * @param {Uint8Array} buffer
 * @param {{depth?: number, onWarn?: (msg: string) => void}} [options]
 * @returns {{messages: object[], auth: {code: number}|null, popularity: number|null, packets: number, warnings: string[]}}
 */
export function decodePackets(buffer, options = {}) {
  const depth = options.depth || 0
  const onWarn = options.onWarn || (() => {})
  const result = { messages: [], auth: null, popularity: null, packets: 0, warnings: [] }
  const warn = (msg) => {
    result.warnings.push(msg)
    onWarn(msg)
  }
  // 递归深度上限：正常最多 2 层（外层压缩包 → 内层业务包）。
  // 设上限是为了防止恶意/损坏的包把栈打穿。
  if (depth > 4) {
    warn('拆包递归过深，已停止（depth=' + depth + '）')
    return result
  }
  const buf = Buffer.from(buffer.buffer ?? buffer, buffer.byteOffset || 0, buffer.byteLength)
  let offset = 0
  while (offset + HEADER_SIZE <= buf.length) {
    const packLen = buf.readUInt32BE(offset)
    const headerLen = buf.readUInt16BE(offset + 4)
    const version = buf.readUInt16BE(offset + 6)
    const operation = buf.readUInt32BE(offset + 8)

    // 长度自洽性检查：头长至少 16、不超出已有字节、总长不短于头长
    if (headerLen < HEADER_SIZE || packLen < headerLen || offset + packLen > buf.length) {
      warn('包头长度不自洽（packLen=' + packLen + ' headerLen=' + headerLen +
        ' offset=' + offset + ' total=' + buf.length + '），丢弃剩余字节')
      break
    }
    const body = buf.subarray(offset + headerLen, offset + packLen)
    result.packets += 1
    offset += packLen

    if (operation === OP.SEND_MSG_REPLY) {
      if (version === PROTOVER.BROTLI || version === PROTOVER.DEFLATE) {
        let inflated
        try {
          inflated = version === PROTOVER.BROTLI ? brotliDecompressSync(body) : inflateSync(body)
        } catch (e) {
          warn('解压失败（ver=' + version + '）：' + String((e && e.message) || e))
          continue
        }
        const inner = decodePackets(inflated, { depth: depth + 1, onWarn: warn })
        result.messages.push(...inner.messages)
        result.packets += inner.packets
        if (inner.popularity !== null) result.popularity = inner.popularity
        continue
      }
      if (version === PROTOVER.NORMAL) {
        if (body.length === 0) continue
        try {
          const parsed = JSON.parse(body.toString('utf8'))
          if (parsed && typeof parsed === 'object') result.messages.push(parsed)
        } catch {
          warn('业务包不是 JSON，已丢弃')
        }
      }
      continue
    }

    if (operation === OP.AUTH_REPLY) {
      try {
        result.auth = JSON.parse(body.toString('utf8'))
      } catch {
        result.auth = { code: -1 }
      }
      continue
    }

    if (operation === OP.HEARTBEAT_REPLY) {
      // 前 4 字节是人气值；后面可能还跟着我们发的心跳包回显，忽略
      if (body.length >= 4) result.popularity = body.readUInt32BE(0)
      continue
    }

    // 其余操作码（含 HANDSHAKE_REPLY 等）对前端无意义，静默丢弃
  }
  return result
}

/**
 * 白名单：只处理这几类消息，其余静默丢弃。
 *
 * **不做 protobuf**（§2.5）。`INTERACT_WORD_V2` / `ONLINE_RANK_V3` 的
 * `data.pb` 是装饰性内容，成熟项目刻意不实现；手写 protobuf 是反复翻车处。
 */
export const CMD_ALLOWLIST = [
  'DANMU_MSG',
  'SEND_GIFT',
  'COMBO_SEND',
  'SUPER_CHAT_MESSAGE',
  'SUPER_CHAT_MESSAGE_DELETE',
  'GUARD_BUY',
  'USER_TOAST_MSG',
  'WATCHED_CHANGE',
  'ROOM_REAL_TIME_MESSAGE_UPDATE',
  'LIVE',
  'PREPARING',
]

/**
 * 把一条原始业务消息归一化成前端可直接渲染的弹幕事件。
 *
 * 归一到 Host 侧的理由：Client 不该知道 `info[0][3]` 这种下标约定
 * （它是 B 站 2019 年那次改版留下的嵌套数组），也不该知道 CMD 白名单。
 *
 * @param {object} raw WebSocket 业务包 JSON
 * @returns {object|null} null 表示按白名单丢弃
 */
export function normalizeDanmaku(raw) {
  if (!raw || typeof raw !== 'object') return null
  // 2019-05-29 起 cmd 可能带后缀，如 `DANMU_MSG:4:0:2:2:2:0`
  const cmd = String(raw.cmd || '').split(':')[0]
  const data = raw.data || {}

  if (cmd === 'DANMU_MSG') {
    const info = raw.info || []
    const meta = info[0] || []
    const user = info[2] || []
    const medal = info[3] || []
    // 未登录时昵称会被脱敏成 `*`，uid 为 0 —— 这里如实保留，不要假装有身份
    return {
      kind: 'danmaku',
      id: String(meta[5] ?? '') + '-' + String(info[1] ?? '').length,
      text: String(info[1] ?? ''),
      color: Number(meta[3]) >>> 0,
      mode: Number(meta[1]) || 0,     // 1/2/3 = 滚动，4 = 底部，5 = 顶部
      size: Number(meta[2]) || 25,
      ts: Number(meta[4]) || 0,
      uid: Number(user[0]) || 0,
      uname: String(user[1] ?? ''),
      admin: Boolean(user[2]),
      guardLevel: Number(info[7]) || 0,   // 0 无，1 总督，2 提督，3 舰长
      medalName: String(medal[1] ?? ''),
      medalLevel: Number(medal[0]) || 0,
      userLevel: Number((info[4] || [])[0]) || 0,
    }
  }

  if (cmd === 'SEND_GIFT') {
    return {
      kind: 'gift',
      uid: Number(data.uid) || 0,
      uname: String(data.uname ?? ''),
      giftName: String(data.giftName ?? ''),
      num: Number(data.num) || 1,
      price: Number(data.price) || 0,
      coinType: String(data.coin_type ?? ''),
      totalCoin: Number(data.total_coin) || 0,
      guardLevel: Number(data.guard_level) || 0,
      ts: Number(data.timestamp) || 0,
    }
  }

  if (cmd === 'COMBO_SEND') {
    return {
      kind: 'combo',
      uid: Number(data.uid) || 0,
      uname: String(data.uname ?? ''),
      giftName: String(data.gift_name ?? data.giftName ?? ''),
      num: Number(data.combo_num || data.total_num) || 1,
      ts: Date.now(),
    }
  }

  if (cmd === 'SUPER_CHAT_MESSAGE') {
    return {
      kind: 'superchat',
      id: String(data.id ?? ''),
      uid: Number(data.uid) || 0,
      uname: String((data.user_info && data.user_info.uname) ?? ''),
      text: String(data.message ?? ''),
      price: Number(data.price) || 0,
      guardLevel: Number((data.user_info && data.user_info.guard_level)) || 0,
      bgColor: String(data.background_color ?? ''),
      bgBottomColor: String(data.background_bottom_color ?? ''),
      endTime: Number(data.end_time) || 0,
      ts: Number(data.start_time) || Date.now(),
    }
  }

  if (cmd === 'SUPER_CHAT_MESSAGE_DELETE') {
    return { kind: 'superchat-delete', ids: (data.ids || []).map(String) }
  }

  if (cmd === 'GUARD_BUY') {
    return {
      kind: 'guard',
      uid: Number(data.uid) || 0,
      uname: String(data.username ?? ''),
      guardLevel: Number(data.guard_level) || 0,   // 1 总督 2 提督 3 舰长
      num: Number(data.num) || 1,
      giftName: String(data.gift_name ?? ''),
      price: Number(data.price) || 0,
      ts: Date.now(),
    }
  }

  if (cmd === 'USER_TOAST_MSG') {
    return {
      kind: 'guard',
      uid: Number(data.uid) || 0,
      uname: String(data.username ?? ''),
      guardLevel: Number(data.guard_level) || 0,
      num: Number(data.num) || 1,
      giftName: String(data.role_name ?? ''),
      price: Number(data.price) || 0,
      ts: Date.now(),
    }
  }

  if (cmd === 'WATCHED_CHANGE') {
    return { kind: 'watched', text: String(data.text_large ?? ''), num: Number(data.num) || 0 }
  }

  if (cmd === 'ROOM_REAL_TIME_MESSAGE_UPDATE') {
    return { kind: 'fans', fans: Number(data.fans) || 0, fansClub: Number(data.fans_club) || 0 }
  }

  if (cmd === 'LIVE') {
    return { kind: 'live' }
  }

  if (cmd === 'PREPARING') {
    return { kind: 'preparing' }
  }

  return null
}

/**
 * 重连退避（§5.2）：`min(5 * 2^(attempt-1), 60)`。
 * 直播真结束时不指数退避 —— 那没意义，5 秒一次探着就行。
 * @param {number} attempt 从 1 开始
 * @param {boolean} [ended] 上游明确说直播结束了
 */
export function reconnectDelay(attempt, ended) {
  const n = Math.max(1, Math.floor(attempt || 1))
  if (ended) return Math.min(n, 5)
  return Math.min(5 * Math.pow(2, n - 1), 60)
}

// ══════════════════════════════════════════════════════════════════════
// M3：扫码登录 / 登录态 / 发弹幕
//
// 设计原则（沿用 M1/M2）：
//   1. 协议与解析写成纯函数（cookie 解析、状态映射、msg/send 参数），
//      能在离线自检里钉死；fetch 部分只做"组装 + 调用"。
//   2. 所有请求都从 Host 半发出（B站 API 无 CORS），浏览器只调我们的代理。
//   3. 凭据只进 ctx.credentials —— 本模块只接收 cookie 字符串，不碰存储。
// ══════════════════════════════════════════════════════════════════════

/** 登录态需要的三个 cookie（少一个发弹幕会 -101）。 */
export const LOGIN_COOKIE_NAMES = ['SESSDATA', 'bili_jct', 'DedeUserID']

/**
 * 从 Set-Cookie 头数组里解析出 cookie 名 → 值。
 *
 * Node 的 `headers.getSetCookie()` 会正确拆分多个 Set-Cookie；
 * 也兼容手工传进来的字符串数组（自检用）。
 * @param {string[]} setCookies
 * @returns {Record<string,string>}
 */
export function parseSetCookies(setCookies) {
  const out = {}
  for (const line of Array.isArray(setCookies) ? setCookies : []) {
    const first = String(line).split(';', 1)[0]
    const eq = first.indexOf('=')
    if (eq <= 0) continue
    const name = first.slice(0, eq).trim()
    const value = first.slice(eq + 1).trim()
    if (name) out[name] = value
  }
  return out
}

/**
 * 把凭据对象拼成 Cookie 头。顺序固定，便于自检断言。
 * @param {{SESSDATA?:string, bili_jct?:string, DedeUserID?:string, buvid3?:string, buvid4?:string}} cred
 */
export function cookieHeader(cred) {
  const pairs = []
  for (const name of LOGIN_COOKIE_NAMES) {
    const value = cred && cred[name]
    if (value) pairs.push(name + '=' + value)
  }
  if (cred && cred.buvid3) pairs.push('buvid3=' + cred.buvid3)
  return pairs.join('; ')
}

/** 判断凭据是否足以尝试登录态校验。 */
export function hasLoginCookies(cred) {
  return Boolean(cred && LOGIN_COOKIE_NAMES.every((name) => Boolean(cred[name])))
}

/**
 * 扫码登录的状态码映射（data.code）。
 * 0 成功 / 86038 已过期 / 86090 已扫未确认 / 86101 未扫描。
 */
export const QR_STATUS = {
  SUCCESS: 0,
  EXPIRED: 86038,
  SCANNED: 86090,
  WAITING: 86101,
}

/** 把扫码 poll 的 data.code 归一成前端好用的状态字。 */
export function qrStatus(code) {
  switch (Number(code)) {
    case QR_STATUS.SUCCESS: return 'success'
    case QR_STATUS.EXPIRED: return 'expired'
    case QR_STATUS.SCANNED: return 'scanned'
    case QR_STATUS.WAITING: return 'waiting'
    default: return 'unknown'
  }
}

/**
 * 生成登录二维码。
 * @returns {Promise<{url: string, qrcodeKey: string}>}
 */
export async function fetchQrcode() {
  const res = await fetch('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', {
    headers: { 'User-Agent': BROWSER_UA, Referer: 'https://passport.bilibili.com/' },
    signal: AbortSignal.timeout(12000),
  })
  const body = await res.json()
  if (body.code !== 0 || !body.data || !body.data.qrcode_key) {
    throw new Error('生成二维码失败：code=' + body.code + ' ' + (body.message || ''))
  }
  return { url: String(body.data.url), qrcodeKey: String(body.data.qrcode_key) }
}

/**
 * 轮询扫码结果。成功时把 Set-Cookie 里的登录字段解析出来。
 *
 * 注意：poll 返回体可能带 `data.url`（扫码跳转），但凭据在 HTTP Set-Cookie 里，
 * 浏览器 JS 读不到（forbidden header）—— 必须由 Host 解析并写进 credentials。
 * @returns {Promise<{status: string, rawCode: number, cookies: Record<string,string>}>}
 */
export async function pollQrcode(qrcodeKey) {
  const res = await fetch(
    'https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=' +
      encodeURIComponent(qrcodeKey),
    {
      headers: { 'User-Agent': BROWSER_UA, Referer: 'https://passport.bilibili.com/' },
      signal: AbortSignal.timeout(12000),
    },
  )
  const body = await res.json()
  const code = Number(body && body.data && body.data.code)
  const status = qrStatus(code)
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie() : []
  const cookies = parseSetCookies(setCookies)
  return { status, rawCode: code, cookies, url: body && body.data && body.data.url }
}

/**
 * 校验登录态。用 nav 的 data.isLogin 判断，不靠 cookie 里有没有字。
 * @returns {Promise<{isLogin: boolean, uname: string, mid: string, needCaptcha: boolean}>}
 */
export async function fetchLoginStatus(cookie) {
  const res = await fetch('https://api.bilibili.com/x/web-interface/nav', {
    headers: {
      'User-Agent': BROWSER_UA,
      Referer: 'https://www.bilibili.com/',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    signal: AbortSignal.timeout(12000),
  })
  const body = await res.json()
  const data = body && body.data || {}
  return {
    isLogin: data.isLogin === true,
    uname: String(data.uname || ''),
    mid: String(data.mid || ''),
    needCaptcha: body.code === -403,
  }
}

/**
 * 构造发弹幕的 POST 参数。
 *
 * 纯函数，便于自检钉死参数名（尤其 csrf=bili_jct、roomid 用真实长 ID、
 * rnd 是秒级时间戳）。返回 URLSearchParams，调用方直接当 body 发。
 */
export function buildDanmakuSendParams(roomId, msg, cred, opts = {}) {
  return {
    roomid: String(roomId),
    msg: String(msg),
    buvid3: String((cred && cred.buvid3) || ''),
    csrf: String((cred && cred.bili_jct) || ''),
    csrf_token: String((cred && cred.bili_jct) || ''),
    bubble: '0',
    color: String((opts && opts.color) || 16777215),
    mode: '1',
    fontsize: '25',
    rnd: String(opts && opts.rnd ? opts.rnd : Math.floor(Date.now() / 1000)),
    dm_type: '0',
  }
}

// ══════════════════════════════════════════════════════════════════════
// M5 · 关注列表 / 批量开播状态 / 点播回放（纯函数 + fetch）
//
// 2026-12-03 实测固定（已写回 dsh-bili-live-plan.md §6.5「实测结论」）：
//   - live_status=1 才有直播流；0/2 的 getRoomPlayInfo 全部 playurl_info:null；
//   - 官方页面下播/轮播不内联播视频，回放是空间里的普通视频稿件；
//   - /x/player/playurl?fnval=0 直接返回 durl（mp4），原生 <video> 可播；
//   - get_status_info_by_uids 免 Cookie，可批量查开播状态。
// ══════════════════════════════════════════════════════════════════════

/** live_status 三态 → UI 状态。自检钉死。 */
export function liveStatusMode(value) {
  const n = Number(value)
  if (n === 1) return 'live'
  if (n === 2) return 'rotation'
  return 'offline'
}

/** 按 batchSize 分批；mid 转字符串、去重、丢非法值。 */
export function chunkMids(mids, batchSize = 100) {
  const size = Number.isFinite(batchSize) && batchSize > 0 ? Math.floor(batchSize) : 100
  const seen = new Set()
  const list = []
  for (const raw of Array.isArray(mids) ? mids : []) {
    const mid = String(raw)
    if (!/^\d{1,20}$/.test(mid) || seen.has(mid)) continue
    seen.add(mid)
    list.push(mid)
  }
  const out = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

/** 把 get_status_info_by_uids 的一条 data 值归一化；自检钉死三态映射。 */
export function normalizeLiveStatus(row) {
  if (!row || typeof row !== 'object') return null
  const mid = String(row.uid ?? '')
  const live_status = Number(row.live_status) || 0
  return {
    mid,
    live_status,
    mode: liveStatusMode(live_status),
    roomId: String(row.room_id ?? ''),
    title: String(row.title ?? ''),
    uname: String(row.uname ?? ''),
    face: String(row.face ?? ''),
    cover: String(row.cover_from_user ?? ''),
    online: Number(row.online) || 0,
  }
}

/** 组装带 WBI 签名的 API URL（GET；参数按 signWbi 的排序规则）。 */
export function signedApiUrl(base, params, mixinKeyStr, wts) {
  const signed = signWbi(params, mixinKeyStr, wts)
  return base + '?' + signed.query + '&w_rid=' + signed.w_rid
}

/**
 * 批量查开播状态。免 Cookie（实测），GET，每次最多 100 个 mid。
 * @returns {Promise<Record<string, object>>} mid → 归一化状态
 */
export async function fetchLiveStatuses(mids) {
  const out = {}
  for (const batch of chunkMids(mids)) {
    const qs = new URLSearchParams()
    for (const mid of batch) qs.append('uids[]', mid)
    const res = await fetch(
      'https://api.live.bilibili.com/room/v1/Room/get_status_info_by_uids?' + qs.toString(),
      { headers: channelHeaders('web'), signal: AbortSignal.timeout(12000) },
    )
    const body = await res.json()
    if (body.code !== 0) throw new Error('批量状态失败：code=' + body.code + ' ' + (body.message || ''))
    for (const [mid, row] of Object.entries(body.data || {})) {
      const item = normalizeLiveStatus({ ...row, uid: row.uid ?? mid })
      if (item) out[mid] = item
    }
  }
  return out
}

/**
 * 解析关注列表响应。
 *
 * ★ 2026-12-03 修复（用户实测"关注里一个在播都没有"）：
 *   `x/relation/followings` 的真实形状是 **`data.list` 是数组 + `data.total`**：
 *     { code:0, data:{ list:[{mid,uname,face,...}], re_version:..., total:141 } }
 *   之前按官方文档旧示例的 `data.list.list` 解析 → 永远 []，
 *   于是下拉栏与顶部头像一个主播都拿不到。这里同时兼容两种形状。
 */
export function parseFollowingList(data) {
  const raw = data || {}
  const list = Array.isArray(raw.list) ? raw.list : ((raw.list && raw.list.list) || [])
  const total = Number(
    raw.total !== undefined && raw.total !== null
      ? raw.total
      : (raw.list && raw.list.total),
  ) || 0
  return {
    entries: (Array.isArray(list) ? list : []).map((row) => ({
      mid: String(row.mid ?? ''),
      uname: String(row.uname ?? ''),
      face: String(row.face ?? ''),
      sign: String(row.sign ?? ''),
    })),
    total,
  }
}

/**
 * 拉关注列表一页（WBI 签名 + Cookie）。ps 实测可用 50。
 * @param {object} [keys] 已取到的 WBI keys；分页时复用，避免每页重取 nav
 */
export async function fetchFollowingPage(mid, page, pageSize, cookie, keys) {
  const wbi = keys && keys.imgKey && keys.subKey ? keys : await fetchWbiKeys(cookie)
  // ★ 2026-12-03 实测：/x/relation/followings/wbi 是 404，正确路径是无 /wbi 的旧路径
  //   （签名仍用 WBI 的 w_rid/wts 拼在 query 上，报错语义与官方一致）。
  const url = signedApiUrl('https://api.bilibili.com/x/relation/followings', {
    vmid: String(mid), pn: String(page), ps: String(pageSize), order: 'desc',
  }, mixinKey(wbi.imgKey, wbi.subKey))
  const res = await fetch(url, {
    headers: { ...channelHeaders('web'), Referer: 'https://space.bilibili.com/' + mid, Cookie: cookie },
    signal: AbortSignal.timeout(12000),
  })
  const body = await res.json()
  if (body.code !== 0) {
    if (body.code === -101 || body.code === -352) {
      const error = new Error('关注列表需要登录或触发风控：code=' + body.code)
      error.reason = body.code === -101 ? 'unauthenticated-bili' : 'risk-control'
      throw error
    }
    throw new Error('关注列表失败：code=' + body.code + ' ' + (body.message || ''))
  }
  return parseFollowingList(body.data)
}

/** 拉全部关注（分页上限 maxPages 页，防无限拉）。WBI keys 只取一次。 */
export async function fetchFollowings(mid, cookie, opts = {}) {
  const pageSize = Number(opts.pageSize) > 0 ? Math.floor(opts.pageSize) : 50
  const maxPages = Number(opts.maxPages) > 0 ? Math.floor(opts.maxPages) : 10
  const entries = []
  let total = 0
  const keys = await fetchWbiKeys(cookie)
  for (let page = 1; page <= maxPages; page += 1) {
    const result = await fetchFollowingPage(mid, page, pageSize, cookie, keys)
    total = result.total
    entries.push(...result.entries)
    if (entries.length >= total || result.entries.length < pageSize) break
  }
  return { entries, total, truncated: total > entries.length }
}

/** 从空间稿件列表里挑最近一场「直播回放」稿件；挑不到就取第一条并标记。 */
export function pickReplayArchive(vlist) {
  const list = Array.isArray(vlist) ? vlist : []
  const replay = list.find((v) => /直播回放|回放|录播/.test(String(v.title || '')))
  if (replay) return { bvid: String(replay.bvid || ''), title: String(replay.title || ''), kind: 'replay' }
  if (list.length === 0) return null
  return { bvid: String(list[0].bvid || ''), title: String(list[0].title || ''), kind: 'archive' }
}

/**
 * 找最近一场点播回放并拿可播 durl。
 * 2026-12-03 实测：机房 IP 上 x/space/wbi/arc/search 会 412/-352；
 * 用户自己网络 + 登录 Cookie 下可用。失败时明确返回 reason，不猜。
 */
export async function resolveReplay(uid, cookie, opts = {}) {
  const keys = await fetchWbiKeys(cookie)
  const mix = mixinKey(keys.imgKey, keys.subKey)
  const searchUrl = signedApiUrl('https://api.bilibili.com/x/space/wbi/arc/search', {
    mid: String(uid), ps: '10', pn: '1', order: 'pubdate', platform: 'web', web_location: '1550101',
  }, mix, opts.wts)
  const searchRes = await fetch(searchUrl, {
    headers: { ...channelHeaders('web'), Referer: 'https://space.bilibili.com/' + uid + '/video', Cookie: cookie },
    signal: AbortSignal.timeout(12000),
  })
  const searchBody = await searchRes.json()
  if (searchBody.code !== 0 || searchRes.status !== 200) {
    const error = new Error('回放列表获取失败：code=' + searchBody.code + ' ' + (searchBody.message || searchRes.status))
    error.reason = searchRes.status === 412 || searchBody.code === -352 ? 'risk-control' : 'risk-control'
    throw error
  }
  // space/arc/search 的稿件列表也是"有时对象有时数组"：两种都接住
  const searchData = searchBody.data || {}
  const vlist = Array.isArray(searchData.list)
    ? searchData.list
    : ((searchData.list && searchData.list.vlist) || [])
  const picked = pickReplayArchive(vlist)
  if (!picked || !picked.bvid) {
    const error = new Error('该主播暂无可播放的直播回放')
    error.reason = 'no-replay'
    throw error
  }
  const viewRes = await fetch('https://api.bilibili.com/x/web-interface/view?bvid=' + picked.bvid, {
    headers: { ...channelHeaders('web'), Referer: 'https://www.bilibili.com/', Cookie: cookie },
    signal: AbortSignal.timeout(12000),
  })
  const viewBody = await viewRes.json()
  if (viewBody.code !== 0 || !viewBody.data) throw new Error('回放稿件信息失败：code=' + viewBody.code)
  const cid = viewBody.data.cid
  const playRes = await fetch(
    'https://api.bilibili.com/x/player/playurl?bvid=' + picked.bvid + '&cid=' + cid +
      '&qn=64&fnval=0&fnver=0&fourk=0',
    { headers: { ...channelHeaders('web'), Referer: 'https://www.bilibili.com/video/' + picked.bvid, Cookie: cookie },
      signal: AbortSignal.timeout(12000) },
  )
  const playBody = await playRes.json()
  if (playBody.code !== 0) throw new Error('回放取流失败：code=' + playBody.code)
  const durl = playBody.data && playBody.data.durl && playBody.data.durl[0]
  if (!durl || !durl.url) {
    const error = new Error('回放没有可播放的 durl')
    error.reason = 'no-replay'
    throw error
  }
  return {
    bvid: picked.bvid, cid, title: picked.title, archiveKind: picked.kind,
    url: durl.url, format: 'mp4', size: Number(durl.size) || 0,
  }
}

/**
 * 发弹幕。返回归一化结果。
 *
 * 两个坑（§5.8）：
 *   1. 部分拒绝仍返回 code=0，但 message/msg 是 "f" 之类的失败提示 —— 必须扫描；
 *   2. POST 绝不自动重试（超时后重试会发两条）。
 *
 * @returns {Promise<{ok: boolean, error?: string, retryable?: boolean}>}
 */
export async function sendLiveDanmaku(roomId, msg, cred, opts = {}) {
  if (!hasLoginCookies(cred)) {
    return { ok: false, error: '发弹幕需要先登录', retryable: false }
  }
  const text = String(msg || '').trim()
  if (!text) return { ok: false, error: '弹幕不能为空', retryable: false }
  const params = buildDanmakuSendParams(roomId, text, cred, opts)
  const body = new URLSearchParams(params).toString()
  const res = await fetch('https://api.live.bilibili.com/msg/send', {
    method: 'POST',
    headers: {
      'User-Agent': BROWSER_UA,
      Referer: 'https://live.bilibili.com/' + roomId,
      Origin: 'https://live.bilibili.com',
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: cookieHeader(cred),
    },
    body,
    signal: AbortSignal.timeout(12000),
  })
  const data = await res.json().catch(() => ({}))
  const code = Number(data && data.code)
  // 部分失败 code=0 但 message/msg 是 "f"；扫两层
  const suspicious = [data && data.message, data && data.msg,
    data && data.data && data.data.message, data && data.data && data.data.msg]
    .filter((v) => typeof v === 'string' && v && v !== 'ok' && v !== '0')
  if (code !== 0 || suspicious.length > 0) {
    const error = suspicious[0] || (data && data.message) || ('发送失败 code=' + code)
    // 频控 10031：熔断，不可重试
    const retryable = code !== 10031 && code !== -101
    return { ok: false, error: String(error), retryable }
  }
  return { ok: true }
}
