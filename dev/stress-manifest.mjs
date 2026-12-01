/**
 * 压测：完整播放链路，反复取流直到两种清单形态都出现过，并各跟到底。
 *
 *   node dev/stress-manifest.mjs [次数，默认 12]
 *
 * 存在理由：app-room 的 HLS 入口实测约 30% 的次数返回**主清单**（master playlist），
 * 子清单指向另一个 CDN 域（`*.smtcdns.net`）。只测一次很容易整轮都落在媒体清单那一侧，
 * 于是"偶发黑屏"永远不会在自检里暴露出来。这个脚本专门把两种形态都逼出来。
 */

import { apply } from '../index.js'

const ROUNDS = Number(process.argv[2] || 12)

const AUTH = { cookie: 'dsh-auth-test=valid' }
let resource
let injectListener
const ctx = {
  effect(factory) { return factory() },
  on(event, listener) { if (event === 'webserver/index-inject') injectListener = listener; return () => {} },
  webServer: { register(route) { resource = route.resource; return () => {} }, getOrigin: () => 'http://127.0.0.1:65020' },
  // 鉴权复用 DSH 的 connection；假实现只复刻"放行 or 401"这个契约
  get: (name) => name === 'connection'
    ? { requestRejection: (req) => (req.headers.get('cookie') === AUTH.cookie ? undefined : 401) }
    : undefined,
}
await apply(ctx)
const call = (path) => resource(new Request('http://127.0.0.1:65020' + path, { headers: AUTH }))
const withToken = (path) => path

let failed = 0
const seenShapes = { media: 0, master: 0 }

for (let round = 1; round <= ROUNDS; round += 1) {
  const playUrl = await (await call(withToken('/bili-live-api/play-url?roomId=6&qn=10000&codec=0'))).json()
  if (!playUrl.ok) {
    console.log(`  ✗ round ${round}: 取流失败 ${playUrl.error}`)
    failed += 1
    continue
  }

  // ── 第一层：可能是媒体清单，也可能是主清单 ──
  let layer = await call(playUrl.stream.url)
  let text = await layer.text()
  if (layer.status !== 200 || !text.startsWith('#EXTM3U')) {
    console.log(`  ✗ round ${round}: 第一层清单异常 status=${layer.status}`)
    failed += 1
    continue
  }

  let shape = 'media'
  if (text.includes('#EXT-X-STREAM-INF')) {
    shape = 'master'
    const variant = text.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'))
    if (!variant || !variant.startsWith('/bili-live-api/hls?u=')) {
      console.log(`  ✗ round ${round}: 主清单的子清单没改写成代理 → ${variant}`)
      failed += 1
      continue
    }
    const second = await call(variant)
    text = await second.text()
    if (second.status !== 200 || !text.startsWith('#EXTM3U')) {
      console.log(`  ✗ round ${round}: 子清单异常 status=${second.status}（很可能是 smtcdns 域名被白名单挡了）`)
      failed += 1
      continue
    }
  }
  seenShapes[shape] += 1

  // ── 分片必须走代理且能真的取到字节 ──
  if (!text.includes('/bili-live-api/media?u=')) {
    console.log(`  ✗ round ${round}: 媒体清单里没有代理分片`)
    failed += 1
    continue
  }
  const segment = text.split('\n').find((l) => l.startsWith('/bili-live-api/media?u='))
  const init = text.includes('URI="/bili-live-api/media?u=')

  const ranged = await call(segment)
  const bytes = await ranged.arrayBuffer()
  if (ranged.status !== 200 || bytes.byteLength === 0) {
    console.log(`  ✗ round ${round}: 分片取不到 status=${ranged.status} bytes=${bytes.byteLength}`)
    failed += 1
    continue
  }
  console.log(`  ✓ round ${round}: ${shape} 形态 · 分片 ${bytes.byteLength}B · init=${init}`)
}

console.log('')
console.log('形态分布：媒体清单 ' + seenShapes.media + ' 次 · 主清单 ' + seenShapes.master + ' 次')
if (seenShapes.master === 0) {
  console.log('⚠ 这一轮没抽到主清单形态；多跑几轮（默认 12 次约能抽到 3~4 次）')
}
console.log(failed === 0 ? '全部通过' : failed + ' 项失败')
process.exitCode = failed === 0 ? 0 : 1
