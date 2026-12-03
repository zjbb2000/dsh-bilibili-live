/**
 * 自检：B 站接口层（不依赖 DSH 运行时，直接 node 跑）
 *
 *   node dev/selfcheck-bili.mjs            仅离线部分
 *   node dev/selfcheck-bili.mjs --network  额外跑真实取流（需要能访问 B 站）
 */

import { readFileSync } from 'node:fs'

import {
  QN_LABEL,
  channelHeaders,
  hostAllowed,
  pickStream,
  rewriteManifest,
  parseSetCookies,
  cookieHeader,
  hasLoginCookies,
  qrStatus,
  buildDanmakuSendParams,
  LOGIN_COOKIE_NAMES,
  liveStatusMode,
  chunkMids,
  normalizeLiveStatus,
  signedApiUrl,
  pickReplayArchive,
  parseFollowingList,
} from '../bili.js'

let failed = 0
function check(name, condition, detail) {
  if (condition) {
    console.log('  ✓ ' + name)
    return
  }
  failed += 1
  console.log('  ✗ ' + name + (detail === undefined ? '' : ' → ' + detail))
}

console.log('域白名单')
check('放行 .bilivideo.com', hostAllowed('d1--cn-gotcha08.bilivideo.com'))
check('放行 api.live.bilibili.com', hostAllowed('api.live.bilibili.com'))
// 主清单的子清单在 smtcdns.net 上（实测约 30% 的取流会走这条路）
check('放行 *.smtcdns.net', hostAllowed('9cb36d10bd61660d02645d485b554895.v.smtcdns.net'))
check('拒绝 evil.com', !hostAllowed('evil.com'))
check('拒绝后缀伪装', !hostAllowed('bilivideo.com.evil.com'))
check('拒绝 smtcdns 伪装', !hostAllowed('smtcdns.net.evil.com'))
check('拒绝裸 bilivideo.com', !hostAllowed('bilivideo.com'))

console.log('通道请求头')
check('web 带 Referer', channelHeaders('web').Referer === 'https://live.bilibili.com/')
check('app 不带 Referer', channelHeaders('app').Referer === undefined)
check('app 用 BiliDroid UA', channelHeaders('app')['User-Agent'].includes('BiliDroid'))
check('未知通道回落 web', channelHeaders('nope').Referer === 'https://live.bilibili.com/')
check('Range 透传', channelHeaders('web', { Range: 'bytes=0-1' }).Range === 'bytes=0-1')

console.log('封装优先级')
check('fMP4 胜过 TS', pickStream([
  { format: 'ts', url: 'a', currentQn: 250 },
  { format: 'fmp4', url: 'b', currentQn: 250 },
]).url === 'b')
check('HLS 胜过 FLV', pickStream([
  { format: 'flv', url: 'a' },
  { format: 'fmp4', url: 'b' },
]).url === 'b')
check('全空返回 null', pickStream([]) === null)

console.log('清单重写')
const base = 'https://d1--cn-gotcha209.bilivideo.com/live-bvc/108822/live_1/index.m3u8?expires=1'
const manifest = [
  '#EXTM3U',
  '#EXT-X-VERSION:7',
  '#EXT-X-MAP:URI="h1.m4s"',
  '#EXTINF:1.00,',
  '528881772.m4s',
  '#EXTINF:1.00,',
  'https://d1--cn-gotcha209.bilivideo.com/live-bvc/108822/live_1/528881773.m4s',
  '#EXT-X-STREAM-INF:BANDWIDTH=1',
  'sub/index.m3u8',
].join('\n')
const out = rewriteManifest(manifest, base, (abs, kind) => `PROXY/${kind}/${encodeURIComponent(abs)}`)
check('保留标签行', out.includes('#EXTM3U') && out.includes('#EXT-X-VERSION:7'))
check('相对分片 → 代理', out.includes('PROXY/media/https%3A%2F%2Fd1--cn-gotcha209'))
check('绝对分片 → 代理', (out.match(/PROXY\/media\//g) || []).length === 3)
check('EXT-X-MAP URI 也改写', out.includes('URI="PROXY/media/'))
check('子清单用 hls 路由', out.includes('PROXY/hls/'))
check('EXTINF 值不丢', out.includes('#EXTINF:1.00,'))

// 实测约 30% 的取流返回主清单，子清单在另一个 CDN 域上
const master = [
  '#EXTM3U',
  '#EXT-X-VERSION:7',
  '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=2560000',
  'https://9cb36d10bd61660d02645d485b554895.v.smtcdns.net/d1--cn-gotcha204-1.bilivideo.com/live-bvc/387511/live_1/index.m3u8?expires=1',
].join('\n')
const masterOut = rewriteManifest(master, base, (abs, kind) => `PROXY/${kind}/${encodeURIComponent(abs)}`)
check('主清单的子清单被改写', masterOut.includes('PROXY/hls/'))
check('主清单的子清单走 smtcdns 域', masterOut.includes('smtcdns.net'))
check('主清单的 STREAM-INF 行保留', masterOut.includes('#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=2560000'))

console.log('画质档位')
check('10000 = 原画', QN_LABEL[10000] === '原画')
check('250 = 超清', QN_LABEL[250] === '超清')

console.log('M3：扫码登录 / cookie / 发弹幕纯函数')
{
  // Set-Cookie 解析：多个 cookie + 带属性
  const parsed = parseSetCookies([
    'SESSDATA=abc%2Fdef; Path=/; HttpOnly; Secure',
    'bili_jct=token123; path=/',
    'DedeUserID=456; expires=Wed, 01 Jan 2031 00:00:00 GMT',
    'buvid3=XYZ; Path=/',
  ])
  check('解析 Set-Cookie 的 SESSDATA', parsed.SESSDATA === 'abc%2Fdef', parsed.SESSDATA)
  check('解析 bili_jct', parsed.bili_jct === 'token123', parsed.bili_jct)
  check('解析 DedeUserID', parsed.DedeUserID === '456', parsed.DedeUserID)
  check('解析 buvid3', parsed.buvid3 === 'XYZ', parsed.buvid3)
  check('三个登录 cookie 名齐全',
    LOGIN_COOKIE_NAMES.join(',') === 'SESSDATA,bili_jct,DedeUserID')

  // cookie 拼装：顺序固定，缺的不写
  const header = cookieHeader({ SESSDATA: 's', bili_jct: 'j', DedeUserID: 'u', buvid3: 'b' })
  check('cookieHeader 顺序固定且带 buvid3',
    header === 'SESSDATA=s; bili_jct=j; DedeUserID=u; buvid3=b', header)
  check('cookieHeader 跳过缺的字段',
    cookieHeader({ SESSDATA: 's' }) === 'SESSDATA=s')
  check('hasLoginCookies：三个齐全为 true',
    hasLoginCookies({ SESSDATA: 's', bili_jct: 'j', DedeUserID: 'u' }) === true)
  check('hasLoginCookies：少一个为 false',
    hasLoginCookies({ SESSDATA: 's', bili_jct: 'j' }) === false)

  // 扫码状态映射
  check('扫码 0 = success', qrStatus(0) === 'success')
  check('扫码 86038 = expired', qrStatus(86038) === 'expired')
  check('扫码 86090 = scanned', qrStatus(86090) === 'scanned')
  check('扫码 86101 = waiting', qrStatus(86101) === 'waiting')
  check('扫码未知码 = unknown', qrStatus(99999) === 'unknown')

  // 发弹幕参数
  const params = buildDanmakuSendParams('7734200', '你好', {
    SESSDATA: 's', bili_jct: 'JCT', DedeUserID: 'u', buvid3: 'BV3',
  }, { rnd: 123456 })
  check('发弹幕 roomid 是真实长 ID', params.roomid === '7734200', params.roomid)
  check('发弹幕 csrf = bili_jct', params.csrf === 'JCT' && params.csrf_token === 'JCT')
  check('发弹幕带 buvid3', params.buvid3 === 'BV3')
  check('发弹幕 rnd 可注入（秒级时间戳）', params.rnd === '123456')
  check('发弹幕 mode=1 / dm_type=0', params.mode === '1' && params.dm_type === '0')
  check('弹幕文本原样传入', params.msg === '你好')
}

console.log('M5：关注 / 状态 / 回放纯函数（§6.5 实测结论钉死）')
{
  check('live_status=1 → live', liveStatusMode(1) === 'live')
  check('live_status=2 → rotation', liveStatusMode(2) === 'rotation')
  check('live_status=0 → offline', liveStatusMode(0) === 'offline')
  check('live_status 缺值 → offline', liveStatusMode(undefined) === 'offline')

  const batches = chunkMids(['1', '2', '2', 'bad', '', '3'], 2)
  check('批量 mid 去重 + 丢非法值', JSON.stringify(batches) === JSON.stringify([['1', '2'], ['3']]), JSON.stringify(batches))
  check('批量 mid 每批上限 100', chunkMids(Array.from({ length: 250 }, (_, i) => String(i))).map((b) => b.length).join(',') === '100,100,50')

  const row = normalizeLiveStatus({ uid: 672328094, live_status: 2, room_id: 22637261, title: '测试', uname: '主播', face: 'f', cover_from_user: 'c', online: 42 })
  check('状态归一化：三态映射', row.mode === 'rotation' && row.live_status === 2)
  check('状态归一化：字段保留', row.roomId === '22637261' && row.title === '测试' && row.face === 'f' && row.online === 42)
  check('状态归一化：空行丢弃', normalizeLiveStatus(null) === null)

  const signed = signedApiUrl('https://api.test/x', { b: '2', a: '1' }, 'KEY', 123)
  check('WBI 签名 URL 带 w_rid 与 wts', signed.includes('w_rid=') && signed.includes('wts=123') && signed.includes('a=1&b=2'))

  const picked = pickReplayArchive([
    { bvid: 'BV1', title: '普通视频' },
    { bvid: 'BV2', title: '【直播回放】2026-12-01' },
  ])
  check('回放稿件优先选标题含「直播回放」', picked.bvid === 'BV2' && picked.kind === 'replay')
  check('没有回放稿件时取最新的一条并标记 archive',
    pickReplayArchive([{ bvid: 'BV3', title: '某视频' }]).kind === 'archive')
  check('空列表返回 null', pickReplayArchive([]) === null)

  // ★ 用户实测回归点：关注列表真实形状是 `data.list` 数组 + `data.total`，
  //   不是 `data.list.list`。按错的形状解析 → 下拉栏和顶部头像永远空。
  const real = parseFollowingList({
    re_version: 0,
    total: 141,
    list: [
      { mid: 7706705, uname: '阿梓', face: 'https://i0.hdslb.com/a.jpg', sign: 's' },
      { mid: 1950658, uname: '主播B', face: 'f', sign: '' },
    ],
  })
  check('关注列表解析：data.list 为数组时能拿到条目', real.entries.length === 2, String(real.entries.length))
  check('关注列表解析：total 取 data.total', real.total === 141, String(real.total))
  check('关注列表解析：条目字段保留',
    real.entries[0].mid === '7706705' && real.entries[0].uname === '阿梓' && real.entries[0].face.includes('i0.hdslb.com'))
  check('关注列表解析：null / 空响应不崩',
    parseFollowingList(null).entries.length === 0 && parseFollowingList(undefined).total === 0)
  check('关注列表解析：兼容旧的 {list:{list,total}} 形状',
    parseFollowingList({ list: { list: [{ mid: 1, uname: 'x' }], total: 3 } }).entries.length === 1 &&
    parseFollowingList({ list: { list: [], total: 3 } }).total === 3)

  // 实测坑：/x/relation/followings/wbi 是 404，必须用无 /wbi 的路径。
  const biliSource = readFileSync(new URL('../bili.js', import.meta.url), 'utf8')
  check('关注列表用无 /wbi 的路径',
    biliSource.includes("'https://api.bilibili.com/x/relation/followings'") &&
    !biliSource.includes('api.bilibili.com/x/relation/followings/wbi'))
}

if (process.argv.includes('--network')) {
  const { resolveStream } = await import('../bili.js')
  console.log('真实取流（room 6）')
  for (const codec of [0, 1, 2]) {
    try {
      const { stream, channel } = await resolveStream('6', 10000, codec)
      console.log(
        `  · codec=${codec} → ${stream.codec} ${stream.format} current_qn=${stream.currentQn} via ${channel}`,
      )
      check(`codec=${codec} 拿到的封装是 HLS`, ['fmp4', 'ts'].includes(stream.format))
      check(`codec=${codec} 的 current_qn 是数字`, stream.currentQn > 0)
    } catch (e) {
      check(`codec=${codec} 取流`, false, String(e.message || e))
    }
  }
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
