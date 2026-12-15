// =============================================================
// ai:list-providers — 处理端失败时回失败信封, 不回空数组
//
// 缺陷形态(2026-12-15):首次启动解压运行组件之前 / 解压失败时, listDshProviders 报错,
// 处理端的兜底 `() => []` 把它变成「一家服务商都没有」, 模型页于是画「没有匹配的服务商」——
// 失败看起来和「没数据」一模一样(src/renderer/lib/ipc-envelope.ts 头注释点名的反模式)。
// 契约:成功回数组; 失败回 { success:false, error }, 原因原样带出来。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listDshProviders: vi.fn(),
  listDshModels: vi.fn(),
}))

vi.mock('../../src/main/services/dsh/dsh-model-settings', () => ({
  listDshProviders: mocks.listDshProviders,
  listDshModels: mocks.listDshModels,
  getDshCurrentRoute: vi.fn(),
  selectDshRoute: vi.fn(),
  syncDshProviderCredential: vi.fn(),
}))
vi.mock('../../src/main/services/pi-ai-service', () => ({ piAIService: {} }))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/ai-list-providers-test' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { registerAIProviderHandlers } = await import('../../src/main/ipc/ai/provider-handlers')
const { invokeRegisteredHandler } = await import('../../src/main/ipc/handle')

const event = {} as never
const providers = [{ id: 'deepseek', name: 'DeepSeek', hasApiKey: false }]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listDshProviders.mockResolvedValue(providers)
  mocks.listDshModels.mockResolvedValue([])
  registerAIProviderHandlers()
})

describe('ai:list-providers', () => {
  it('成功: 数组原样回', async () => {
    await expect(invokeRegisteredHandler('ai:list-providers', event, [])).resolves.toEqual(providers)
  })

  it('失败: 回失败信封并带原因, 不回空数组', async () => {
    mocks.listDshProviders.mockRejectedValue(
      new Error('模型运行组件没有准备好：组件压缩包校验失败，请重新安装应用'),
    )
    const result = (await invokeRegisteredHandler('ai:list-providers', event, [])) as unknown
    expect(Array.isArray(result)).toBe(false)
    expect(result).toEqual({
      success: false,
      error: '模型运行组件没有准备好：组件压缩包校验失败，请重新安装应用',
    })
  })
})

describe('ai:list-models', () => {
  it('失败仍回空数组(服务商区已经把原因报出来了, 模型表不重复报)', async () => {
    mocks.listDshModels.mockRejectedValue(new Error('模型运行组件没有准备好：x'))
    await expect(invokeRegisteredHandler('ai:list-models', event, ['deepseek'])).resolves.toEqual([])
  })
})
