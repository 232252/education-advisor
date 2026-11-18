// =============================================================
// batch 107 — selectModelForRun DSH 路由跳过 key 检查
// 路由分支直返模型不查 hasApiKey,与 selectModel 不对称:
// 教师删 key 后对话仍选路由模型撞认证错,而非回落默认 provider。
// 契约: 路由 provider 无 key → 回落 settings tier;有 key 仍优先路由。
// =============================================================

import os from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getDshCurrentRoute: vi.fn(),
  getApiKey: vi.fn(),
  getSettings: vi.fn(),
  getModel: vi.fn(),
  resolveModel: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))
vi.mock('../../src/main/services/dsh/dsh-model-settings', () => ({
  getDshCurrentRoute: mocks.getDshCurrentRoute,
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: mocks.getApiKey },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: mocks.getSettings },
}))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  getEnvApiKey: vi.fn(() => undefined),
  getModel: mocks.getModel,
  getModels: vi.fn(() => []),
  getProviders: vi.fn(() => []),
}))
vi.mock('../../src/main/services/pi-ai/model-utils', () => ({
  resolveModel: mocks.resolveModel,
  buildOllamaModel: vi.fn(),
  parseOllamaParamB: vi.fn(),
}))

const { selectModelForRun } = await import('../../src/main/services/agent-model-selector')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getSettings.mockReturnValue({
    models: {
      defaultProvider: 'openai',
      defaultModel: 'gpt-fallback',
      highQualityModel: '',
      lowCostModel: '',
      customModels: {},
    },
  })
  mocks.getModel.mockReturnValue(undefined)
  mocks.resolveModel.mockReturnValue(undefined)
})

describe('selectModelForRun — 路由 key 守卫', () => {
  it('路由 provider 无 key 回落默认(缺陷形态: 直返路由模型撞认证错)', () => {
    mocks.getDshCurrentRoute.mockReturnValue({ provider: 'anthropic', model: 'claude-x' })
    mocks.getApiKey.mockImplementation((p: string) => (p === 'openai' ? 'sk-openai' : undefined))
    mocks.getModel.mockImplementation((p: string, m: string) => {
      if (p === 'anthropic' && m === 'claude-x') return { id: 'claude-x', provider: 'anthropic' }
      if (p === 'openai' && m === 'gpt-fallback') return { id: 'gpt-fallback', provider: 'openai' }
      return undefined
    })
    const model = selectModelForRun('high_quality')
    expect((model as { id: string }).id).toBe('gpt-fallback')
  })

  it('路由 provider 有 key 仍优先路由(回归锚)', () => {
    mocks.getDshCurrentRoute.mockReturnValue({ provider: 'anthropic', model: 'claude-x' })
    mocks.getApiKey.mockReturnValue('sk-any')
    mocks.getModel.mockImplementation((p: string, m: string) =>
      p === 'anthropic' && m === 'claude-x' ? { id: 'claude-x', provider: 'anthropic' } : undefined,
    )
    const model = selectModelForRun('high_quality')
    expect((model as { id: string }).id).toBe('claude-x')
  })
})
