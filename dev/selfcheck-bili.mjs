/**
 * 自检：B 站接口层（不依赖 DSH 运行时，直接 node 跑）
 *
 *   node dev/selfcheck-bili.mjs            仅离线部分
 *   node dev/selfcheck-bili.mjs --network  额外跑真实取流（需要能访问 B 站）
 */

import {
  QN_LABEL,
  channelHeaders,
  hostAllowed,
  pickStream,
  rewriteManifest,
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
