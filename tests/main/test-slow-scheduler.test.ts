// =============================================================
// batch 218 — 慢调度器审计(scripts/lib/slow-scheduler.mjs + scripts/test-slow-scheduler.mjs)
//
// 契约:
//   - slowEnv:给 vitest 子进程的环境 —— NODE_OPTIONS 追加 --require <桩>(保留原有的),带开关与延迟;
//   - sentinelStatus:从 vitest 的 JSON 报告里认出哨兵用例的结论;
//   - verdict:哨兵没过就不算数(那场审计等于一次普通跑);其余看退出码;
//   - 仓库现状:npm script 在、CI 接了、哨兵文件在且平时跳过、桩的路径在。
// =============================================================

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_DELAY_MS, SENTINEL_FILE, resolveDelay, sentinelStatus, slowEnv, verdict } from '../../scripts/lib/slow-scheduler.mjs'

const REPO = join(import.meta.dirname, '../..')

describe('slowEnv', () => {
  it('adds --require <stub> to NODE_OPTIONS, keeps what was there, and carries the switch and delay', () => {
    const env = slowEnv({ PATH: '/bin', NODE_OPTIONS: '--trace-warnings' }, '/repo/scripts/lib/slow-scheduler-stub.cjs')
    expect(env).toEqual({
      PATH: '/bin',
      NODE_OPTIONS: '--trace-warnings --require "/repo/scripts/lib/slow-scheduler-stub.cjs"',
      EA_SLOW_SCHEDULER: '1',
      EA_SLOW_SCHEDULER_DELAY_MS: String(DEFAULT_DELAY_MS),
    })
    expect(slowEnv({}, '/stub.cjs', { delay: 40 }).NODE_OPTIONS).toBe('--require "/stub.cjs"')
    expect(slowEnv({}, '/stub.cjs', { delay: 40 }).EA_SLOW_SCHEDULER_DELAY_MS).toBe('40')
  })

  it('turns Windows backslashes into forward slashes — inside NODE_OPTIONS quotes a backslash is an escape', () => {
    // 本机第一次端到端跑就栽在这里:--require "C:\Users\…" 被解析成 C:Users…
    expect(slowEnv({}, 'C:\\repo\\scripts\\lib\\slow-scheduler-stub.cjs').NODE_OPTIONS).toBe(
      '--require "C:/repo/scripts/lib/slow-scheduler-stub.cjs"',
    )
  })
})

describe('resolveDelay', () => {
  it('takes the default when unset, and refuses anything that would switch the stub off', () => {
    expect(resolveDelay(undefined)).toBe(DEFAULT_DELAY_MS)
    expect(resolveDelay('')).toBe(DEFAULT_DELAY_MS)
    expect(resolveDelay('40')).toBe(40)
    for (const off of ['0', '-5', 'abc']) expect(() => resolveDelay(off)).toThrow(/必须大于 0|必须是大于 0/)
  })
})

describe('sentinelStatus', () => {
  const report = (status: string) => ({
    testResults: [
      { name: '/repo/tests/renderer/pages/classes/useClassGradesAnalytics.test.tsx', assertionResults: [{ fullName: '别的用例', status: 'passed' }] },
      { name: `/repo/tests/renderer/${SENTINEL_FILE}`, assertionResults: [{ fullName: '慢调度器的桩在当前 worker 里生效: setImmediate 被推迟了', status }] },
    ],
  })

  it('finds the sentinel wherever it sits in the report and tells passed from anything else', () => {
    expect(sentinelStatus(report('passed'))).toBe('passed')
    expect(sentinelStatus(report('skipped'))).toBe('not passed (skipped)')
    expect(sentinelStatus(report('pending'))).toBe('not passed (pending)')
  })

  it('says missing when the sentinel was not run at all', () => {
    expect(sentinelStatus({ testResults: [] })).toBe('missing')
    expect(sentinelStatus(undefined)).toBe('missing')
  })
})

describe('verdict', () => {
  it('does not count an audit whose stub never reached the worker, whatever the tests said', () => {
    const result = verdict(0, 'not passed (skipped)', true)
    expect(result.ok).toBe(false)
    expect(result.text).toContain('哨兵')
    expect(verdict(0, 'missing', true).ok).toBe(false)
  })

  it('is green only when the sentinel passed and so did the tests', () => {
    expect(verdict(0, 'passed', true).ok).toBe(true)
    expect(verdict(1, 'passed', true).ok).toBe(false)
    expect(verdict(0, 'missing', false).ok).toBe(true)
  })
})

describe('the repository', () => {
  it('wires the audit into npm and CI, and ships the sentinel and the stub it points at', () => {
    const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
    expect(pkg.scripts['test:slow']).toBe('node scripts/test-slow-scheduler.mjs')
    const ci = readFileSync(join(REPO, '.github', 'workflows', 'ci.yml'), 'utf8')
    const testStep = ci.indexOf('run: npm run test:coverage')
    const slowStep = ci.indexOf('run: npm run test:slow')
    expect(slowStep).toBeGreaterThan(testStep)
    expect(existsSync(join(REPO, 'scripts', 'lib', 'slow-scheduler-stub.cjs'))).toBe(true)
  })

  it('keeps the sentinel skipped in a normal run', () => {
    const source = readFileSync(join(REPO, 'tests', 'renderer', SENTINEL_FILE), 'utf8')
    expect(source).toContain('it.skipIf(!process.env.EA_SLOW_SCHEDULER)')
  })
})
