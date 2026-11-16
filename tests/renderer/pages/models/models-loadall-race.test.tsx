// =============================================================
// batch 82 — loadAll 须纳入序号守卫(竞态)
// loadAll 不增/查 reqSeqRef:页面挂载 loadAll 在途时用户新增自定义模型
// 触发 invalidateAndRefresh,新列表先写、loadAll 旧响应后到直接覆盖 →
// 新模型从列表消失。契约: loadAll 每 provider 领取并校验 seq,旧响应丢弃。
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelInfo, ProviderInfo } from '@shared/types'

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

describe('loadAll — 序号守卫', () => {
  it('loadAll 在途时 invalidate 新列表先写,旧 loadAll 响应不覆盖', async () => {
    let resolveLoadAll: (v: ModelInfo[]) => void = () => {}
    mocks.listModels
      // loadAll 的拉取(旧,挂起)
      .mockImplementationOnce(() => new Promise<ModelInfo[]>((r) => (resolveLoadAll = r)))
      // invalidateAndRefresh 的拉取(新,立即返回含新模型)
      .mockImplementationOnce(async () => [model('new-model')])
    const { result } = renderHook(() => useProviderModelsCache())
    const providers = [{ id: 'p', hasApiKey: true }] as ProviderInfo[]

    // 挂载批量加载(旧,挂起)
    let loadAllDone: Promise<void>
    act(() => {
      loadAllDone = result.current.loadAll(providers)
    })
    // 用户新增自定义模型触发刷新(新,立即返回)
    await act(async () => {
      await result.current.invalidateAndRefresh('p')
    })
    await waitFor(() =>
      expect(result.current.getModels('p').map((m) => m.id)).toEqual(['new-model']),
    )
    // loadAll 旧响应迟到
    await act(async () => {
      resolveLoadAll([model('old-model')])
      await loadAllDone
    })
    // 仍是新模型(序号守卫丢弃旧 loadAll 响应)
    expect(result.current.getModels('p').map((m) => m.id)).toEqual(['new-model'])
  })

  it('无并发时 loadAll 正常写缓存(回归锚)', async () => {
    mocks.listModels.mockResolvedValueOnce([model('m1')])
    const { result } = renderHook(() => useProviderModelsCache())
    await act(async () => {
      await result.current.loadAll([{ id: 'p', hasApiKey: true }] as ProviderInfo[])
    })
    expect(result.current.getModels('p').map((m) => m.id)).toEqual(['m1'])
  })
})