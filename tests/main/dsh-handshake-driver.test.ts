// =============================================================
// batch 235 — 启动门禁的护栏时限（两个驱动脚本）与握手驱动脚本的收尾
//
// 缺陷形态：dsh-sdk-client 的 initialize 护栏默认 10 秒、请求护栏默认 60 秒 —— 按空闲机器定的。
// 本机 CPU 被别的应用占到约 98% 时，握手有时 3 秒、有时超过 10 秒，门禁时红时绿
// （两次运行分别红了不同的步骤；CI 的 runner 空闲，在它上面 1.7 秒就过）。护栏不是被测行为，
// 只防卡死：按「机器压满时多久」定（batch232 同一类）。另一处：握手失败后第一步的驱动脚本
// 只设了 exitCode、没关客户端 —— 客户端拉起的子进程还活着，事件循环排不空，进程一直挂到
// 外层的 170 秒护栏才被杀。
//
// 契约：
//   - scripts/lib/dsh-agent-turn-driver.cjs 导出 GATE_TIMEOUTS，第四、五步的驱动脚本自己用它；
//   - 第一步的驱动脚本（tests/main/helpers/dsh-handshake-driver.ts）把同一组时限传给客户端；
//   - 握手失败：关掉客户端再退出，退出码 1，stderr 里有报错。
// 门禁本体在 tests/main/dsh-dist-boot.test.ts（默认跳过，要给产物目录）。
// =============================================================

import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HANDSHAKE_DRIVER } from './helpers/dsh-handshake-driver'
import { tempDir } from './helpers/temp-dir'

const { GATE_TIMEOUTS } = createRequire(import.meta.url)(
  join(import.meta.dirname, '..', '..', 'scripts', 'lib', 'dsh-agent-turn-driver.cjs'),
) as { GATE_TIMEOUTS: { initializeTimeoutMs: number; requestTimeoutMs: number } }
const FAKE_SDK = join(import.meta.dirname, 'helpers', 'fixtures', 'fake-sdk-entry.mjs')
const TURN_DRIVER = join(import.meta.dirname, '..', '..', 'scripts', 'lib', 'dsh-agent-turn-driver.cjs')

/** 把驱动脚本落盘，用普通 Node 当子进程跑一遍（与门禁同形：参数是绝对路径，超时是外层护栏）。 */
function runHandshakeDriver(mode: 'ok' | 'reject') {
  const dir = tempDir('ea-handshake-driver-')
  const driver = join(dir, 'driver.cjs')
  const options = join(dir, 'options.jsonl')
  writeFileSync(driver, HANDSHAKE_DRIVER)
  writeFileSync(options, '')
  const run = spawnSync(process.execPath, [driver, FAKE_SDK, 'dsh-bin', join(dir, 'home'), dir], {
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...process.env, EA_FAKE_SDK_MODE: mode, EA_FAKE_SDK_OPTIONS: options },
  })
  const received = readFileSync(options, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
  return { run, received }
}

describe('门禁驱动脚本的护栏时限', () => {
  it('握手与请求的护栏按「机器压满时多久」定：都远高于 dsh-sdk-client 的默认值（握手 10 秒）', () => {
    expect(GATE_TIMEOUTS.initializeTimeoutMs).toBeGreaterThanOrEqual(60_000)
    expect(GATE_TIMEOUTS.requestTimeoutMs).toBeGreaterThanOrEqual(60_000)
  })

  it('第一步的驱动脚本把这一组时限原样传给了客户端；握手成功时退出码 0', () => {
    const { run, received } = runHandshakeDriver('ok')
    expect(run.status, run.stderr).toBe(0)
    expect(JSON.parse(run.stdout)).toEqual({ name: 'fake-runtime', version: '0.0.0' })
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject(GATE_TIMEOUTS)
  })

  it('握手失败：关掉客户端再退出（退出码 1，stderr 里有报错）—— 不留一个活着的事件循环去耗外层的护栏', () => {
    const { run } = runHandshakeDriver('reject')
    // 修之前：驱动脚本不关客户端，假的 SDK 留着的定时器让进程排不空，一直挂到被外层超时杀掉（status 为 null）
    expect(run.status, `status=${run.status} signal=${run.signal}`).toBe(1)
    expect(run.stderr).toContain('fake: initialize timed out')
  })

  it('第四、五步的驱动脚本用的是同一组（源码接线）', () => {
    expect(readFileSync(TURN_DRIVER, 'utf8')).toMatch(/new mod\.HarnessClient\(\{[^}]*\.\.\.GATE_TIMEOUTS/)
  })
})
