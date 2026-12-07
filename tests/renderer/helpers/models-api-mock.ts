// =============================================================
// 模型页测试的 IPC 替身单一来源(当前模型卡 / 服务商编辑卡 / 整页)
// 用法:
//   vi.mock('<rel>/src/renderer/lib/ipc-client',
//     async () => (await import('<rel>/helpers/models-api-mock')).mockIpcClient)
//   import { modelsApiMocks, resetModelsApiMocks, setDshRoute } from '<rel>/helpers/models-api-mock'
// 每个用例前调 resetModelsApiMocks():清调用记录并装上「成功」的缺省实现。
// =============================================================

import { vi } from 'vitest'

export interface DshRoute {
  provider: string
  model: string
}

export const modelsApiMocks = {
  getDshRoute: vi.fn(),
  selectDshRoute: vi.fn(),
  listModels: vi.fn(),
  listProviders: vi.fn(),
  testConnection: vi.fn(),
  setApiKey: vi.fn(),
  deleteApiKey: vi.fn(),
  oauthLogin: vi.fn(),
  addCustomModel: vi.fn(),
  updateCustomModel: vi.fn(),
  deleteCustomModel: vi.fn(),
  settingsGet: vi.fn(),
  settingsSet: vi.fn(),
}

/**
 * dsh 当前模型的「真值」:getDshRoute 读它、selectDshRoute 写它——与真实主进程一样。
 * 界面是重新读 dsh 才显示新模型的,替身必须真的会写,
 * 否则「设为当前模型」的用例只测到一次 IPC 调用,测不到界面跟着变。
 */
let dshRoute: DshRoute | null = null

export function setDshRoute(route: DshRoute | null): void {
  dshRoute = route
}

export const mockIpcClient = {
  // 与真实 errText 同义:Error 取 message,其余 String 化
  errText: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  getAPI: () => ({
    ai: {
      getDshRoute: modelsApiMocks.getDshRoute,
      selectDshRoute: modelsApiMocks.selectDshRoute,
      listModels: modelsApiMocks.listModels,
      listProviders: modelsApiMocks.listProviders,
      testConnection: modelsApiMocks.testConnection,
      setApiKey: modelsApiMocks.setApiKey,
      deleteApiKey: modelsApiMocks.deleteApiKey,
      oauthLogin: modelsApiMocks.oauthLogin,
      addCustomModel: modelsApiMocks.addCustomModel,
      updateCustomModel: modelsApiMocks.updateCustomModel,
      deleteCustomModel: modelsApiMocks.deleteCustomModel,
    },
    settings: { get: modelsApiMocks.settingsGet, set: modelsApiMocks.settingsSet },
  }),
}

/** 清掉调用记录、当前模型归零,并给每个通道装上「成功」的缺省实现 */
export function resetModelsApiMocks(): void {
  vi.clearAllMocks()
  dshRoute = null
  modelsApiMocks.getDshRoute.mockImplementation(async () => dshRoute)
  modelsApiMocks.selectDshRoute.mockImplementation(async (selection: DshRoute) => {
    dshRoute = selection
    return selection
  })
  modelsApiMocks.listProviders.mockResolvedValue([])
  modelsApiMocks.listModels.mockResolvedValue([])
  modelsApiMocks.testConnection.mockResolvedValue({ success: true, latencyMs: 1, model: 'm' })
  modelsApiMocks.setApiKey.mockResolvedValue({ success: true })
  modelsApiMocks.deleteApiKey.mockResolvedValue({ success: true })
  modelsApiMocks.oauthLogin.mockResolvedValue({ success: true })
  modelsApiMocks.addCustomModel.mockResolvedValue({ success: true })
  modelsApiMocks.updateCustomModel.mockResolvedValue({ success: true })
  modelsApiMocks.deleteCustomModel.mockResolvedValue({ success: true })
  modelsApiMocks.settingsGet.mockResolvedValue({ models: {}, chat: {} })
  modelsApiMocks.settingsSet.mockResolvedValue({ success: true })
}
