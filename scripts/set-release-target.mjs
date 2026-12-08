#!/usr/bin/env node
/**
 * 一键把仓库信息从占位符改成真实 GitHub 账号。
 *
 *   node scripts/set-release-target.mjs <github-username> [--repo <repo-name>]
 *
 * 只改四处：package.json 的 author / homepage / repository.url / bugs.url，以及
 * LICENSE 的版权行。改完请跑 `node dev/selfcheck-client.mjs` 确认那两条
 * 「不是占位符」的断言转绿 —— 它们在占位符未填时**故意红**，就是拦着别把
 * GITHUB_USERNAME 发出去。
 *
 * 为什么要有这个脚本：占位符分散在 JSON 与纯文本两种文件里，手改容易漏一处，
 * 而漏掉的后果是 npm 页面链到 404 仓库（自检能抓，但不如一步到位）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

const args = process.argv.slice(2)
const user = (args.find((a) => !a.startsWith('--')) || '').trim()
const repoFlag = args.indexOf('--repo')
const repo = repoFlag >= 0 ? String(args[repoFlag + 1] || '').trim() : 'dsh-bilibili-live'

if (!user) {
  console.error('用法：node scripts/set-release-target.mjs <github-username> [--repo <repo-name>]')
  process.exit(1)
}
if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(user)) {
  console.error('GitHub 用户名不合法：' + user)
  process.exit(1)
}
if (!/^[A-Za-z0-9._-]+$/.test(repo)) {
  console.error('仓库名不合法：' + repo)
  process.exit(1)
}

const base = 'https://github.com/' + user + '/' + repo

// ── package.json ──
const pkgPath = join(ROOT, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
pkg.author = user
pkg.homepage = base + '#readme'
pkg.repository = { type: 'git', url: 'git+https://github.com/' + user + '/' + repo + '.git' }
pkg.bugs = { url: base + '/issues' }
// 保持原有的键顺序稳定（JSON.stringify 会按插入顺序输出）
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')

// ── LICENSE ──
const licPath = join(ROOT, 'LICENSE')
const lic = readFileSync(licPath, 'utf8')
writeFileSync(licPath, lic.replace(/Copyright \(c\) \d{4} \S+/, 'Copyright (c) ' + new Date().getFullYear() + ' ' + user))

console.log('已写入：')
console.log('  author     ' + user)
console.log('  homepage   ' + base + '#readme')
console.log('  repository git+https://github.com/' + user + '/' + repo + '.git')
console.log('  bugs       ' + base + '/issues')
console.log('  LICENSE    Copyright (c) ' + new Date().getFullYear() + ' ' + user)
console.log('')
console.log('下一步：node dev/selfcheck-client.mjs   # 两条「不是占位符」断言应转绿')
