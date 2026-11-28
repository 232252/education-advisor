// =============================================================
// batch 179 — ollama serve:启动等待期间"停止"名存实亡(进程照起)
//
// batch42 只加了并发 start 的 in-flight 去重,没处理 stop 与在途 start 的交叉:
//   1. 用户在 startServe 的"健康等待(SERVE_WAIT_MS)"期间点停止 —— stopServe 看到
//      state.process 已经是新进程就 kill,但 doStartServe 随后仍继续跑健康检查并
//      返回(易用性问题);更糟的是若停止发生在 spawn 之前(还在 await
//      isServeRunning()),进程会在"已停止"之后才被拉起,没人再 kill → 孤儿
//      ollama 进程占着 11434 端口,下次启动直接冲突;
//   2. 停止后残留的 in-flight promise:stop 之后再 start 会复用旧 promise,
//      返回上一次的结果而不真正启动。
//
// 契约:stop 必须让在途 start 感知(取消),已拉起的进程立即 kill、返回 false;
// 停止后的下一次 start 是全新的一次启动。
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
    killCalls: number
    kill: () => boolean
  }
  proc.stdout = Object.assign(new EventEmitter(), { destroy: vi.fn() })
  proc.stderr = Object.assign(new EventEmitter(), { destroy: vi.fn() })
  proc.killed = false
  proc.killCalls = 0
  proc.kill = () => {
    proc.killCalls += 1
    proc.killed = true
    return true
  }
  return proc
}

let procs: ReturnType<typeof fakeProc>[] = []

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  procs = []
  mocks.spawn.mockImplementation(() => {
    const p = fakeProc()
    procs.push(p)
    return p
  })
  mocks.resolveBinaryPath.mockReturnValue('/usr/bin/ollama')
})
afterEach(() => {
  vi.useRealTimers()
})

describe('ollama serve — stop 与在途 start 交叉', () => {
  it('健康等待期间 stop:刚拉起的进程被 kill,start 返回 false(不谎报已启动)', async () => {
    const { startServe, stopServe } = await import('../../src/main/services/ollama/serve')
    const state: ServeState = { process: null }
    // 首次检查(去重)false;健康等待后的检查 true —— 旧实现会在用户已点停止后
    // 仍返回 true(界面显示"已启动",实际进程已被杀、状态为空)。
    mocks.isServeRunning.mockResolvedValueOnce(false).mockResolvedValue(true)

    const starting = startServe(state)
    // 让 doStartServe 走到 spawn 之后、健康等待中
    await vi.advanceTimersByTimeAsync(10)
    expect(mocks.spawn).toHaveBeenCalledTimes(1)

    stopServe(state)
    await vi.advanceTimersByTimeAsync(20_000)
    const ok = await starting

    expect(ok).toBe(false)
    expect(procs[0]?.killCalls ?? 0).toBeGreaterThanOrEqual(1)
    expect(state.process).toBeNull()
  })

  it('spawn 之前就 stop:不再拉起进程', async () => {
    const { startServe, stopServe } = await import('../../src/main/services/ollama/serve')
    const state: ServeState = { process: null }
    // 首次健康检查挂起,制造"还在 await isServeRunning()"的窗口
    let releaseFirst!: (v: boolean) => void
    mocks.isServeRunning.mockImplementationOnce(
      () =>
        new Promise<boolean>((r) => {
          releaseFirst = r
        }),
    )

    const starting = startServe(state)
    await vi.advanceTimersByTimeAsync(0)
    stopServe(state)
    releaseFirst(false)
    await vi.advanceTimersByTimeAsync(20_000)
    const ok = await starting

    expect(ok).toBe(false)
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it('停止后再次 start 是全新启动(不复用旧 in-flight 结果)', async () => {
    const { startServe, stopServe } = await import('../../src/main/services/ollama/serve')
    const state: ServeState = { process: null }
    mocks.isServeRunning.mockResolvedValue(false)

    const first = startServe(state)
    await vi.advanceTimersByTimeAsync(10)
    stopServe(state)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await first).toBe(false)

    // 第二次启动:健康检查成功 → 应真正 spawn 第二个进程并返回 true
    mocks.isServeRunning.mockResolvedValue(false)
    const second = startServe(state)
    await vi.advanceTimersByTimeAsync(10)
    mocks.isServeRunning.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await second).toBe(true)
    expect(mocks.spawn).toHaveBeenCalledTimes(2)
    expect(state.process).toBe(procs[1])
  })
})
