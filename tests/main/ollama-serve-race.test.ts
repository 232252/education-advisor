// =============================================================
// batch 42 — ollama startServe 检查-启动须有 in-flight 锁
// await isServeRunning() 与 spawn 间无锁;并发两调用均通过检查各自
// spawn,state.process 被覆盖,首个进程成孤儿,stopServe 杀不到。
// 契约: 并发两次 startServe 只 spawn 一次(共享同一 in-flight 启动)。
// =============================================================

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServeState } from '../../src/main/services/ollama/serve'

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  isServeRunning: vi.fn(),
  resolveBinaryPath: vi.fn(() => '/usr/bin/ollama'),
}))

vi.mock('node:child_process', () => ({ spawn: mocks.spawn }))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))
vi.mock('../../src/main/services/ollama/detection', () => ({
  isServeRunning: mocks.isServeRunning,
  resolveBinaryPath: mocks.resolveBinaryPath,
}))

function fakeProc() {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter
    stderr: EventEmitter
    killed: boolean
    kill: () => boolean
  }
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.killed = false
  proc.kill = () => true
  return proc
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  mocks.spawn.mockImplementation(() => fakeProc())
})
afterEach(() => {
  vi.useRealTimers()
})

describe('ollama startServe — 并发启动去重', () => {
  it('并发两次 startServe 只 spawn 一次', async () => {
    const { startServe } = await import('../../src/main/services/ollama/serve')
    const state: ServeState = { process: null }
    // 初始检查恒返回 false(未运行): 无 in-flight 锁时两次并发调用都通过
    // 检查各自 spawn。健康检查也返回 false 不影响 spawn 计数断言。
    mocks.isServeRunning.mockResolvedValue(false)

    const p1 = startServe(state)
    const p2 = startServe(state)
    await vi.advanceTimersByTimeAsync(20000)
    await Promise.all([p1, p2])

    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })
})