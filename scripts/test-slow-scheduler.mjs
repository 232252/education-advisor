#!/usr/bin/env node
// 慢调度器审计:在「每个调度器任务都推迟若干毫秒」的条件下跑测试,把渲染层的时序竞态从偶发变成必现。
//
//   npm run test:slow                               # 渲染层全部(tests/renderer),每个任务推迟 15 ms
//   npm run test:slow -- tests/renderer/pages/classes
//   EA_SLOW_SCHEDULER_DELAY_MS=40 npm run test:slow  # 窗口拉得更大
//
// 做法:子进程的 NODE_OPTIONS 里加 --require <桩>,在 tests/setup.ts 加载 React 之前把调度器用的
// setImmediate 换成推迟版。桩必须真的进到 worker 的沙箱,否则这场审计就是一次普通跑 —— 所以每次都带一个
// 哨兵用例,它没过就判失败。时序竞态为什么靠「拉大窗口」而不是「加次数」,见 docs/QUALITY_PLAYBOOK.md 1.9。
//
// 退出码:测试失败时的退出码;哨兵没过一律 1。仍然跑在私有临时目录里(经 scripts/test-private-tmp.mjs)。
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveDelay, SENTINEL_FILE, slowEnv, sentinelStatus, verdict } from './lib/slow-scheduler.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const STUB = join(ROOT, 'scripts', 'lib', 'slow-scheduler-stub.cjs')
const SENTINEL = join('tests', 'renderer', SENTINEL_FILE)

let delay
try {
  delay = resolveDelay(process.env.EA_SLOW_SCHEDULER_DELAY_MS)
} catch (error) {
  console.error(`[test-slow-scheduler] ${error.message}`)
  process.exit(1)
}

const args = process.argv.slice(2)
// 用 -t 筛用例时哨兵也会被筛掉,查不了:原样透传、不查
const checked = !args.includes('-t') && !args.includes('--testNamePattern')
const targets = args.filter((arg) => !arg.startsWith('-'))
const forwarded = checked ? [...(targets.length ? targets : ['tests/renderer']), SENTINEL] : args
const report = join(tmpdir(), `ea-slow-${process.pid}.json`)
console.log(`[test-slow-scheduler] 每个调度器任务推迟 ${delay} ms;${checked ? '带哨兵' : '不查哨兵(-t 筛选用例)'}`)

const child = spawn(
  process.execPath,
  [join(ROOT, 'scripts', 'test-private-tmp.mjs'), 'run', ...forwarded, '--reporter=default', '--reporter=json', `--outputFile.json=${report}`],
  { stdio: 'inherit', env: slowEnv(process.env, STUB, { delay }) },
)

child.on('exit', (code) => {
  let status = 'missing'
  if (checked && existsSync(report)) {
    try {
      status = sentinelStatus(JSON.parse(readFileSync(report, 'utf8')))
    } catch {
      status = 'unreadable report'
    }
  }
  rmSync(report, { force: true })
  const result = verdict(checked ? (code ?? 1) : code ?? 1, status, checked)
  console.log(`[test-slow-scheduler] ${result.text}${checked ? `(哨兵:${status})` : ''}`)
  process.exit(result.ok ? 0 : 1)
})
