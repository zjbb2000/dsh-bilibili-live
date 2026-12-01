/**
 * dsh-bili-live · B 站接口层（纯函数 + fetch，不依赖 Cordis）
 *
 * 独立成模块的理由：取流与清单重写是本项目最容易随 B 站风控变化的部分，
 * 单独文件便于直接跑自检、也便于快速修补。
 *
 * 2026-12-01 实测固定的事实：
 *   - app-room 缺 device_name 直接 -400；
 *   - codec=1 走 app-room 能得到 hevc，codec=2 能得到 av1，但都只有 HLS；
 *   - 未登录时无论哪条通道 current_qn 都是 250，accept_qn 仍列 10000 —— 所以实际画质只认 current_qn；
 *   - HLS 清单里分片是相对地址；分片不带签名也能取到，清单本身不带签名一定 403。
 */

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

/** app-room 通道：尊重 qn，HEVC / AV1 只有这条路。 */
export async function fetchAppRoom(roomId, qn, codec) {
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
  const res = await fetch(
    'https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?' + qs.toString(),
    { headers: { 'User-Agent': APP_UA }, signal: AbortSignal.timeout(12000) },
  )
  const body = await res.json()
  if (body.code !== 0) throw new Error('code=' + body.code + ' ' + (body.message || ''))
  const playurl = body.data && body.data.playurl_info && body.data.playurl_info.playurl
  if (!playurl) throw new Error('缺少 playurl_info')
  return flatten(playurl)
}

/** web 通道：兜底，只有 AVC，未登录固定 250。 */
export async function fetchWebRoom(roomId, qn) {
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
  const res = await fetch(
    'https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?' + qs.toString(),
    { headers: channelHeaders('web'), signal: AbortSignal.timeout(12000) },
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
export async function resolveStream(roomId, qn, codec) {
  const notes = []
  try {
    const candidates = await fetchAppRoom(roomId, qn, codec)
    const picked = pickStream(candidates)
    if (picked) return { stream: picked, channel: 'app', notes }
    notes.push('app-room 没有可用地址')
  } catch (e) {
    notes.push('app-room 失败：' + String((e && e.message) || e))
  }
  try {
    const candidates = await fetchWebRoom(roomId, qn)
    const picked = pickStream(candidates)
    if (picked) return { stream: picked, channel: 'web', notes }
    notes.push('web 通道没有可用地址')
  } catch (e) {
    notes.push('web 失败：' + String((e && e.message) || e))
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
