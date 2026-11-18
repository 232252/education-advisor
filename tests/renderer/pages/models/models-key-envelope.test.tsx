// =============================================================
// batch 110 — useModelsData 三处信封假成功
// ①测试连接成功后 setApiKey {success:false} 被忽略 → 显示「连接成功」
//   但 Key 实际未保存(下次运行撞认证错)。
// ②deleteApiKey {success:false} 被忽略 → toast「已删除」但 Key 仍在。
// ③settings.set(providerBlacklist) {success:false} 被忽略 → toast
//   「已隐藏」但黑名单未落盘。
// 契约: 三处失败信封 → 错误反馈,不出成功提示。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listProviders: vi.fn(),
  listModels: vi.fn(),
  testConnection: vi.fn(),
  setApiKey: vi.fn(),
  deleteApiKey: vi.fn(),
  oauthLogin: vi.fn(),
  addCustomModel: vi.fn(),
  updateCustomModel: vi.fn(),
  deleteCustomModel: vi.fn(),
  settingsGet: vi.fn(),
  settingsSet: vi.fn(),
}))

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  errText: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  getAPI: () => ({
    ai: {
      listProviders: mocks.listProviders,
      listModels: mocks.listModels,
      testConnection: mocks.testConnection,
      setApiKey: mocks.setApiKey,
      deleteApiKey: mocks.deleteApiKey,
      oauthLogin: mocks.oauthLogin,
      addCustomModel: mocks.addCustomModel,
      updateCustomModel: mocks.updateCustomModel,
      deleteCustomModel: mocks.deleteCustomModel,
    },
    settings: { get: mocks.settingsGet, set: mocks.settingsSet },
  }),
}))

vi.mock('../../../../src/renderer/stores/toastStore', () => ({ toast: toastMocks }))

import { useModelsData } from '../../../../src/renderer/pages/Models/hooks/useModelsData'

async function flushInitial(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

async function renderLoaded() {
  const rendered = renderHook(() => useModelsData())
  await flushInitial()
  return rendered
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listProviders.mockResolvedValue([
    { id: 'openai', name: 'OpenAI', supportsOAuth: false, hasApiKey: true, modelCount: 1 },
  ])
  mocks.listModels.mockResolvedValue([])
  mocks.settingsGet.mockResolvedValue({ models: { providerBlacklist: [] } })
  mocks.settingsSet.mockResolvedValue({ success: true })
  mocks.setApiKey.mockResolvedValue({ success: true })
  mocks.deleteApiKey.mockResolvedValue({ success: true })
})

describe('useModelsData — 信封失败不得假成功', () => {
  it('测试连接 ok 但 setApiKey 失败 → 错误态,不显示连接成功', async () => {
    mocks.testConnection.mockResolvedValue({ success: true, latencyMs: 5, model: 'gpt-test' })
    mocks.setApiKey.mockResolvedValue({ success: false })
    const { result } = await renderLoaded()
    act(() => result.current.handleApiKeyChange('openai', 'sk-test'))
    await act(async () => {
      await result.current.handleTestConnection('openai')
    })
    expect(result.current.testResults.openai?.kind).toBe('error')
    expect(result.current.testResults.openai?.key).not.toBe('page.models.test.ok')
  })

  it('deleteApiKey success:false → toast.error,不报已删除', async () => {
    mocks.deleteApiKey.mockResolvedValue({ success: false })
    const { result } = await renderLoaded()
    await act(async () => {
      await result.current.handleDeleteApiKey('openai')
    })
    expect(toastMocks.error).toHaveBeenCalled()
    expect(toastMocks.success).not.toHaveBeenCalled()
    expect(result.current.testResults.openai?.key).not.toBe('page.models.test.deleted')
  })

  it('黑名单 settings.set success:false → toast.error,不报已隐藏', async () => {
    mocks.settingsSet.mockResolvedValue({ success: false, error: 'disk full' })
    const { result } = await renderLoaded()
    await act(async () => {
      await result.current.handleHideProvider('openai')
    })
    expect(toastMocks.error).toHaveBeenCalled()
    expect(toastMocks.success).not.toHaveBeenCalled()
  })

  it('成功路径行为不变(回归锚)', async () => {
    mocks.testConnection.mockResolvedValue({ success: true, latencyMs: 5, model: 'gpt-test' })
    const { result } = await renderLoaded()
    act(() => result.current.handleApiKeyChange('openai', 'sk-test'))
    await act(async () => {
      await result.current.handleTestConnection('openai')
    })
    expect(result.current.testResults.openai?.key).toBe('page.models.test.ok')
    await act(async () => {
      await result.current.handleDeleteApiKey('openai')
    })
    expect(toastMocks.success).toHaveBeenCalled()
  })
})
