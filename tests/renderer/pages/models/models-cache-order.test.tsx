// =============================================================
// batch 33 — invalidateAndRefresh 并发乱序不得旧覆新
// 无序号守卫:连续增删自定义模型触发两次刷新,慢的旧响应最后落盘
// → 刚加的模型消失。契约: 仅最新一次刷新的响应可写缓存。
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelInfo } from '@shared/types'

const mocks = vi.hoisted(() => ({ listModels: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ ai: { listModels: mocks.listModels } }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { useProviderModelsCache } from '../../../../src/renderer/pages/Models/hooks/useProviderModelsCache'

function model(id: string): ModelInfo {
  return {
    id,
    name: id,
    providerId: 'p',
    api: 'openai-completions',
    contextWindow: 8192,
    maxOutputTokens: 1024,
    costPerInputToken: 0,
    costPerOutputToken: 0,
    costCacheRead: 0,
    costCacheWrite: 0,
    supportsReasoning: false,
    baseUrl: '',
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})
afterEach(() => {
  vi.clearAllMocks()
})

describe('invalidateAndRefresh — 并发乱序守卫', () => {
  it('慢的旧刷新响应不覆盖新刷新结果', async () => {
    let resolveOld: (v: ModelInfo[]) => void = () => {}
    mocks.listModels
      .mockImplementationOnce(() => new Promise<ModelInfo[]>((r) => (resolveOld = r)))
      .mockImplementationOnce(async () => [model('new-model')])
    const { result } = renderHook(() => useProviderModelsCache())
    // 第一次刷新(旧,挂起)
    let oldDone: Promise<void>
    act(() => {
      oldDone = result.current.invalidateAndRefresh('p')
    })
    // 第二次刷新(新,立即返回含新模型)
    await act(async () => {
      await result.current.invalidateAndRefresh('p')
    })
    await waitFor(() => expect(result.current.getModels('p').map((m) => m.id)).toEqual(['new-model']))
    // 旧响应迟到
    await act(async () => {
      resolveOld([model('old-model')])
      await oldDone
    })
    // 仍是新模型(序号守卫丢弃旧响应)
    expect(result.current.getModels('p').map((m) => m.id)).toEqual(['new-model'])
  })
})