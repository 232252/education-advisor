// =============================================================
// batch 36 — 模型选择器默认值不得覆盖 await 期间的手动选择
// providers 先渲染,用户在 settings/listModels await 期间已选模型;
// 流程返回后仅查 cancelled 未复查 selection refs → 默认值覆盖手选。
// 契约: 应用默认前复查 refs,已有手选则不覆盖。
// =============================================================

import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearWindowApi, setWindowApi } from '../helpers/window-api'

const listProvidersMock = vi.fn()
const listModelsMock = vi.fn()
const settingsGetMock = vi.fn()

vi.mock('../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

beforeEach(() => {
  vi.clearAllMocks()
  listProvidersMock.mockResolvedValue([
    { id: 'p1', name: 'P1', modelCount: 1, hasApiKey: true, hidden: false, supportsOAuth: false },
  ])
  listModelsMock.mockResolvedValue([{ id: 'm1', name: 'M1' }])
  settingsGetMock.mockResolvedValue({ models: {} })
  setWindowApi({
    ai: { listProviders: listProvidersMock, listModels: listModelsMock },
    settings: { get: settingsGetMock },
  })
})
afterEach(() => {
  clearWindowApi()
})

import { ModelSelector } from '../../../src/renderer/components/ModelSelector'

describe('ModelSelector — 默认值不覆盖手选', () => {
  it('await 期间用户已选 → 默认流程不覆盖', async () => {
    const onSelect = vi.fn()
    let resolveSettings: (v: unknown) => void = () => {}
    settingsGetMock.mockImplementationOnce(() => new Promise((r) => (resolveSettings = r)))
    const { rerender } = render(
      <ModelSelector selectedProvider="" selectedModel="" onSelect={onSelect} />,
    )
    // 等 providers 加载完进入 await settings
    await waitFor(() => expect(listProvidersMock).toHaveBeenCalled())
    // 用户在 await 期间手动选择
    rerender(<ModelSelector selectedProvider="p1" selectedModel="m1" onSelect={onSelect} />)
    onSelect.mockClear()
    // settings 迟到返回
    await act(async () => {
      resolveSettings({ models: { defaultProvider: 'p1', defaultModel: 'm1' } })
      await new Promise((r) => setTimeout(r, 50))
    })
    // 默认流程不得再 onSelect 覆盖手选
    expect(onSelect).not.toHaveBeenCalled()
  })
})