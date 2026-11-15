// =============================================================
// batch 40 — useLocalModels.refresh 须有代际守卫
// 无代际守卫: 慢速 listModels(服务仍在)晚于新一轮 detect(服务已停,
// 置 [])返回时,旧模型列表覆盖空态。契约: 仅最新一次 refresh 可写
// installed,旧响应晚到不覆盖。
// 用 10s 定时刷新驱动第二轮(refresh 未暴露),fake timers 推进。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  detect: vi.fn(),
  listModels: vi.fn(),
  onPullProgress: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    ollama: {
      detect: mocks.detect,
      listModels: mocks.listModels,
      onPullProgress: mocks.onPullProgress,
      startServe: vi.fn(),
      pullModel: vi.fn(),
      deleteModel: vi.fn(),
    },
  }),
  errText: (e: unknown) => String(e),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useLocalModels } from '../../../../src/renderer/pages/Models/hooks/useLocalModels'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  mocks.onPullProgress.mockReturnValue(vi.fn())
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('useLocalModels.refresh — 代际守卫', () => {
  it('慢速旧 listModels 晚到不覆盖新一轮的空态', async () => {
    // 第一轮: 服务在跑,listModels 挂起(慢)
    const slowList = deferred<Array<{ name: string }>>()
    mocks.detect.mockResolvedValueOnce({ available: true, serveRunning: true })
    mocks.listModels.mockImplementationOnce(() => slowList.promise)

    const { result } = renderHook(() => useLocalModels())
    await flush() // 初始 refresh 触发,停在 listModels

    // 第二轮(10s 定时刷新): 服务已停 → installed 应为 []
    mocks.detect.mockResolvedValueOnce({ available: true, serveRunning: false })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000)
    })
    await flush()
    expect(result.current.installed).toEqual([])

    // 旧 listModels 此刻才返回(带旧模型列表)
    await act(async () => {
      slowList.resolve([{ name: 'llama3' }])
      await flush()
    })

    // 旧响应不得覆盖新一轮的空态
    expect(result.current.installed).toEqual([])
  })
})