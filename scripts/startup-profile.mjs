#!/usr/bin/env node
// 主进程启动剖析:用开发树的 Electron 起一次应用(临时用户目录),给主进程挂上 require 计时,
// 跑一会儿后关掉,报告「入口包加载了多久、加载了哪些 npm 包」,并核对名单上的包没在启动时被加载。
//
//   npm run startup:profile                      # 默认等 20 秒;名单见 scripts/lib/startup-lazy-externals.mjs
//   npm run startup:profile -- --wait 30000      # 机器慢时多等一会儿
//   npm run startup:profile -- --assert-not none # 只看报告,不下结论
//   npm run startup:profile -- --json out.json   # 报告另存一份
//
// 先 npm run build(剖析的是 dist/main)。会弹一下应用窗口。退出码:1 = 名单上的包在启动时被加载了;
// 2 = 没法剖析(没构建、起不来、没出报告)。只能在本机跑,不进 CI。
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { attributeEntryLoad, judgeStartupProfile } from './lib/startup-profile.mjs'
import { LAZY_EXTERNALS } from './lib/startup-lazy-externals.mjs'

const nativeRequire = createRequire(import.meta.url)
const ROOT = resolve(import.meta.dirname, '..')
const SHIM = join(ROOT, 'scripts', 'lib', 'startup-require-timing.cjs')

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const at = args.indexOf(name)
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback
}
const waitMs = Number(option('--wait', '20000'))
const assertNot = option('--assert-not', LAZY_EXTERNALS.join(','))
const forbidden = assertNot === 'none' ? [] : assertNot.split(',').map((name) => name.trim()).filter(Boolean)
const jsonOut = option('--json', '')

const entry = join(ROOT, 'dist', 'main', 'index.cjs')
if (!existsSync(entry)) {
  console.error('startup-profile: 找不到 dist/main/index.cjs —— 先 npm run build')
  process.exit(2)
}
const electronPath = nativeRequire('electron')
const userData = mkdtempSync(join(tmpdir(), 'ea-startup-profile-'))
const reportPath = join(userData, 'startup-report.json')

const env = {
  ...process.env,
  // NODE_OPTIONS 里路径用正斜杠(Node 把反斜杠当转义);保留已有的选项
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${SHIM.replaceAll('\\', '/')}`.trim(),
  EA_REQUIRE_TIMING_OUT: reportPath,
  EA_REQUIRE_TIMING_MS: String(Math.max(5000, waitMs - 5000)),
}
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(electronPath, [ROOT, `--user-data-dir=${userData}`], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
let consoleOutput = ''
child.stdout.on('data', (chunk) => (consoleOutput += chunk))
child.stderr.on('data', (chunk) => (consoleOutput += chunk))
const exited = new Promise((done) => child.once('exit', done))
await new Promise((done) => setTimeout(done, waitMs))
if (child.exitCode === null) child.kill()
await Promise.race([exited, new Promise((done) => setTimeout(done, 3000))])

const startupLines = (dir) => {
  const logs = join(dir, 'logs')
  if (!existsSync(logs)) return []
  return readdirSync(logs).flatMap((name) => readFileSync(join(logs, name), 'utf8').split('\n'))
    .filter((line) => line.includes('[Startup]'))
    .map((line) => line.slice(-140))
}
let report = null
try {
  report = JSON.parse(readFileSync(reportPath, 'utf8'))
} catch {
  report = null
}
if (jsonOut && report) {
  mkdirSync(resolve(jsonOut, '..'), { recursive: true })
  writeFileSync(jsonOut, JSON.stringify(report, null, 1))
}

const { entryMs, problems } = judgeStartupProfile(report, { forbidden })
for (const line of startupLines(userData)) console.log(line)
if (!report) {
  console.error('startup-profile: 没有启动报告。输出开头:\n' + consoleOutput.slice(0, 800))
  rmSync(userData, { recursive: true, force: true })
  process.exit(2)
}
console.log(`入口包加载(最外层 require index.cjs):${entryMs ?? '没量到'} ms;运行时 node ${report.node}${report.electron ? ` / electron ${report.electron}` : ''}`)
console.log(`启动期间加载过的 npm 包 ${report.packages.length} 个`)
// 入口包直接 require 的,就是启动闭包里的静态依赖;其余是它们带起来的
const direct = report.packages.filter((name) => (report.importers?.[name] ?? []).includes('dist/main'))
console.log(`其中由入口包直接 require 的 ${direct.length} 个:${direct.join(', ')}`)
// (batch244)哪些包占的是入口包求值的时间(挪走它们才省启动时间),哪些是之后才加载的
const attribute = (rows) => rows.map((row) => `${row.name} ${row.ms}ms`).join(', ')
const { duringEntry, afterEntry } = attributeEntryLoad(report)
if (duringEntry.length > 0 || afterEntry.length > 0) {
  const entryTotal = duringEntry.reduce((sum, row) => sum + row.ms, 0)
  console.log(`入口包求值期间加载的 npm 包(各含自己带起来的下级,按耗时;合计 ${Math.round(entryTotal * 10) / 10} ms):${attribute(duringEntry) || '无'}`)
  console.log(`入口包求值之后、出报告之前才加载的(挪走它们不省启动时间):${attribute(afterEntry) || '无'}`)
}
if (forbidden.length > 0) console.log(`不该在启动时加载的名单:${forbidden.join(', ')}`)
for (const problem of problems) console.error(`✗ ${problem}`)
if (problems.length === 0 && forbidden.length > 0) console.log('✓ 名单上的包都没有在启动时加载')
rmSync(userData, { recursive: true, force: true })
process.exit(problems.length === 0 ? 0 : 1)
