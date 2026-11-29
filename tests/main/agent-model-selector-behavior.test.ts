// =============================================================
// batch 268 — agent-model-selector 的决策表(候选 1:50 个分支没盖)
//
// 真的 pi-ai/model-utils(resolveModel / buildOllamaModel / parseOllamaParamB)、
// 真的 costScore、真的 resolveApiKey 委托都参与,只替换四个外部源:
// 官方目录、密钥(keystore / 环境变量)、settings、对话选择器写入的 DSH 路由。
//
// 顺带照出的缺陷:默认服务商是本地 Ollama、又没配具体模型时,Ollama 没启动 / 没下载模型
// 会让 selectModel 一路「falling through」扫到有 key 的云端服务商 —— 教师选本地是为了
// 学生数据不出机器,结果悄悄改走云端并按云端计费;没有云端 key 时报的又是
// 「No model available with a configured API key」,让 Ollama 用户去配 API key。
// 契约:本地服务商列不出模型就地报清楚,不再往下扫云端。
// =============================================================

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type Cost = [input: number, output: number]
type Row = { id: string; provider?: string; baseUrl?: string; contextWindow?: number; api?: string }

const world = vi.hoisted(() => ({
  settings: { models: {} as Record<string, unknown> },
  keys: new Map<string, string>(),
  envKeys: new Map<string, string>(),
  catalog: new Map<string, Array<Record<string, unknown>>>(),
  /** 官方目录查不到、一查就抛错的服务商(自定义网关) */
  throwing: new Set<string>(),
  route: null as null | { provider?: string; model?: string },
}))

vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => world.settings },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: (provider: string) => world.keys.get(provider) },
}))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  getEnvApiKey: (provider: string) => world.envKeys.get(provider),
  getModel: (provider: string, modelId: string) =>
    world.catalog.get(provider)?.find((m) => m.id === modelId),
  getModels: (provider: string) => {
    if (world.throwing.has(provider)) throw new Error(`Unknown provider: ${provider}`)
    return [...(world.catalog.get(provider) ?? [])]
  },
  getProviders: () => [...world.catalog.keys()],
}))
vi.mock('../../src/main/services/dsh/dsh-model-settings', () => ({
  getDshCurrentRoute: () => world.route,
}))

import {
  hasApiKey,
  resolveApiKey,
  selectModel,
  selectModelForRun,
} from '../../src/main/services/agent-model-selector'
import { OLLAMA_OPENAI_BASE_URL } from '../../src/main/services/ollama/constants'

beforeAll(() => {
  // selectModel 每一步都打日志;这里只断言选出来的模型
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterAll(() => {
  vi.restoreAllMocks()
})

beforeEach(() => {
  world.settings = { models: {} }
  world.keys.clear()
  world.envKeys.clear()
  world.catalog.clear()
  world.throwing.clear()
  world.route = null
})

/** 在官方目录里登记一个服务商及其模型(按 [输入价, 输出价]) */
function official(provider: string, ...rows: Array<[id: string, cost: Cost]>) {
  world.catalog.set(
    provider,
    rows.map(([id, [input, output]]) => ({
      id,
      name: id,
      provider,
      api: 'openai-completions',
      baseUrl: '',
      reasoning: false,
      input: ['text'],
      cost: { input, output, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 100_000,
      maxTokens: 8000,
    })),
  )
}

/** settings.models 的默认形态 + 覆盖项 */
function use(over: Record<string, unknown>) {
  world.settings = {
    models: {
      defaultProvider: '',
      defaultModel: '',
      highQualityModel: '',
      lowCostModel: '',
      customModels: {},
      ...over,
    },
  }
}

/** 教师在「模型」页加的自定义模型 */
function customModel(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    name: id,
    contextWindow: 200_000,
    maxOutputTokens: 8000,
    supportsReasoning: false,
    costPerInputToken: 0,
    costPerOutputToken: 0,
    ...over,
  }
}

const idOf = (model: Row) => model.id

describe('hasApiKey / resolveApiKey — 服务商能不能用', () => {
  it('Ollama 这类本地服务商不需要 key,始终可用', () => {
    expect(hasApiKey('ollama')).toBe(true)
  })

  it('keystore 里有 key 才可用;resolveApiKey 给出的就是这把 key', () => {
    expect(hasApiKey('openai')).toBe(false)
    expect(resolveApiKey('openai')).toBeUndefined()
    world.keys.set('openai', 'sk-keystore')
    expect(hasApiKey('openai')).toBe(true)
    expect(resolveApiKey('openai')).toBe('sk-keystore')
  })

  it('keystore 没有时,环境变量里的 key 也算;keystore 的优先', () => {
    world.envKeys.set('deepseek', 'sk-env')
    expect(hasApiKey('deepseek')).toBe(true)
    expect(resolveApiKey('deepseek')).toBe('sk-env')
    world.keys.set('deepseek', 'sk-keystore')
    expect(resolveApiKey('deepseek')).toBe('sk-keystore')
  })
})

describe('selectModel — 配置的具体模型', () => {
  it('tier 专属模型优先于默认模型,两个 tier 可以各用各的', () => {
    official('openai', ['gpt-small', [0.1, 0.2]], ['gpt-mid', [1, 2]], ['gpt-big', [5, 10]])
    world.keys.set('openai', 'sk-openai')
    use({
      defaultProvider: 'openai',
      defaultModel: 'gpt-mid',
      highQualityModel: 'gpt-big',
      lowCostModel: 'gpt-small',
    })
    expect(idOf(selectModel('high_quality'))).toBe('gpt-big')
    expect(idOf(selectModel('low_cost'))).toBe('gpt-small')
  })

  it('tier 槽位空着时用默认模型', () => {
    official('openai', ['gpt-mid', [1, 2]])
    world.keys.set('openai', 'sk-openai')
    use({ defaultProvider: 'openai', defaultModel: 'gpt-mid' })
    expect(idOf(selectModel('high_quality'))).toBe('gpt-mid')
    expect(idOf(selectModel('low_cost'))).toBe('gpt-mid')
  })

  it('配置的模型不在官方目录、但在教师加的自定义模型里 → 用它,上下文窗口按教师填的来', () => {
    world.keys.set('my-gateway', 'sk-gw')
    use({
      defaultProvider: 'my-gateway',
      defaultModel: 'gw-big',
      customModels: { 'my-gateway': [customModel('gw-big', { contextWindow: 900_000 })] },
    })
    const model = selectModel('high_quality') as Row
    expect(model.id).toBe('gw-big')
    expect(model.provider).toBe('my-gateway')
    expect(model.contextWindow).toBe(900_000)
  })

  it('默认服务商没有 key 时跳过配置的具体模型,改扫其他有 key 的服务商,并按 tier 挑', () => {
    official('openai', ['gpt-big', [5, 10]])
    official('deepseek', ['ds-cheap', [0.1, 0.2]], ['ds-decent', [1, 2]])
    world.keys.set('deepseek', 'sk-deepseek')
    use({ defaultProvider: 'openai', defaultModel: 'gpt-big' })
    expect(idOf(selectModel('high_quality'))).toBe('ds-decent')
    expect(idOf(selectModel('low_cost'))).toBe('ds-cheap')
  })

  it('配置的模型解析不到时,在该服务商的目录里按 tier 挑(贵 / 便宜)', () => {
    official('openai', ['cheap', [0.1, 0.2]], ['decent', [1, 2]])
    world.keys.set('openai', 'sk-openai')
    use({ defaultProvider: 'openai', defaultModel: 'gone-model' })
    expect(idOf(selectModel('high_quality'))).toBe('decent')
    expect(idOf(selectModel('low_cost'))).toBe('cheap')
  })
})

describe('selectModel — 官方目录里没有的服务商(自定义网关)', () => {
  it('目录一查就抛错也不中断:改用该服务商的第一个自定义模型', () => {
    world.keys.set('my-gateway', 'sk-gw')
    world.throwing.add('my-gateway')
    use({
      defaultProvider: 'my-gateway',
      customModels: { 'my-gateway': [customModel('gw-a'), customModel('gw-b')] },
    })
    expect(idOf(selectModel('high_quality'))).toBe('gw-a')
  })

  it('目录是空的(不抛错)也用第一个自定义模型', () => {
    world.keys.set('my-gateway', 'sk-gw')
    use({ defaultProvider: 'my-gateway', customModels: { 'my-gateway': [customModel('gw-a')] } })
    expect(idOf(selectModel('low_cost'))).toBe('gw-a')
  })
})

describe('selectModel — 默认服务商没有可用模型时扫其他服务商', () => {
  it('只看有 key 的;没 key 的服务商即使有模型也跳过', () => {
    official('openai')
    official('anthropic', ['claude-x', [1, 5]])
    official('deepseek', ['ds-cheap', [0.1, 0.2]], ['ds-decent', [1, 2]])
    world.keys.set('openai', 'sk-openai')
    world.keys.set('deepseek', 'sk-deepseek')
    use({ defaultProvider: 'openai' })
    expect(idOf(selectModel('high_quality'))).toBe('ds-decent')
    expect(idOf(selectModel('low_cost'))).toBe('ds-cheap')
  })

  it('教师配了自定义模型的服务商(自建网关)不在官方目录里,也会被扫到', () => {
    world.keys.set('my-gateway', 'sk-gw')
    use({ defaultProvider: 'openai', customModels: { 'my-gateway': [customModel('gw-a')] } })
    const model = selectModel('high_quality') as Row
    expect(model.id).toBe('gw-a')
    expect(model.provider).toBe('my-gateway')
  })

  it('扫到的服务商目录一查就抛错也不中断:接着看它的自定义模型', () => {
    official('openai')
    official('flaky')
    world.keys.set('openai', 'sk-openai')
    world.keys.set('flaky', 'sk-flaky')
    world.throwing.add('flaky')
    use({ defaultProvider: 'openai', customModels: { flaky: [customModel('flaky-a')] } })
    expect(idOf(selectModel('low_cost'))).toBe('flaky-a')
  })
})

describe('selectModel — 本地 Ollama', () => {
  it('没配具体模型时,从已安装列表里按参数规模挑:high_quality 最大、low_cost 最小', () => {
    use({ defaultProvider: 'ollama' })
    const installed = ['llama3.2:1b', 'qwen2.5:14b', 'qwen3']
    expect(idOf(selectModel('high_quality', installed))).toBe('qwen2.5:14b')
    expect(idOf(selectModel('low_cost', installed))).toBe('llama3.2:1b')
  })

  it('规模解析不出来的按 8 参与排序;分不出大小就保留列表里的第一个', () => {
    use({ defaultProvider: 'ollama' })
    expect(idOf(selectModel('high_quality', ['llama3.2:1b', 'mistral:7b', 'qwen3']))).toBe('qwen3')
    expect(idOf(selectModel('low_cost', ['llama3.2:1b', 'mistral:7b', 'qwen3']))).toBe(
      'llama3.2:1b',
    )
    expect(idOf(selectModel('high_quality', ['mistral', 'qwen3']))).toBe('mistral')
    expect(idOf(selectModel('low_cost', ['mistral', 'qwen3']))).toBe('mistral')
  })

  it('配了具体模型就用它:构造为指向本地端点的零成本模型', () => {
    use({ defaultProvider: 'ollama', defaultModel: 'qwen2.5:7b' })
    const model = selectModel('high_quality', ['llama3.2:1b']) as Row
    expect(model.id).toBe('qwen2.5:7b')
    expect(model.baseUrl).toBe(OLLAMA_OPENAI_BASE_URL)
    expect(model.api).toBe('openai-completions')
  })

  it('Ollama 列不出模型(没启动 / 没下载)时直接报清楚,不悄悄改走有 key 的云端服务商', () => {
    official('deepseek', ['deepseek-flash', [0.01, 0.02]])
    world.keys.set('deepseek', 'sk-deepseek')
    use({ defaultProvider: 'ollama' })
    expect(() => selectModel('high_quality', [])).toThrow(/Ollama.*(?:启动|下载)/)
  })

  it('没有云端 key 时也是同一句说人话的提示,而不是让人去配 API key', () => {
    use({ defaultProvider: 'ollama' })
    expect(() => selectModel('low_cost', undefined)).toThrow(/Ollama.*(?:启动|下载)/)
  })
})

describe('selectModel — 一个可用的模型都没有', () => {
  it('报错并提示去配 key', () => {
    official('openai', ['gpt-mid', [1, 2]])
    use({ defaultProvider: 'openai', defaultModel: 'gpt-mid' })
    expect(() => selectModel('high_quality')).toThrow(/No model available with a configured API key/)
  })
})

describe('selectModelForRun — 对话选择器写入的路由', () => {
  it('路由指向官方目录里的模型 → 用它,即使 settings 的 tier 指向别的', () => {
    official('anthropic', ['claude-x', [1, 5]])
    official('openai', ['gpt-mid', [1, 2]])
    world.keys.set('anthropic', 'sk-anthropic')
    world.keys.set('openai', 'sk-openai')
    use({ defaultProvider: 'openai', highQualityModel: 'gpt-mid' })
    world.route = { provider: 'anthropic', model: 'claude-x' }
    expect(idOf(selectModelForRun('high_quality'))).toBe('claude-x')
  })

  it('路由指向教师加的自定义模型 → 也认', () => {
    world.keys.set('my-gateway', 'sk-gw')
    use({ customModels: { 'my-gateway': [customModel('gw-big', { contextWindow: 900_000 })] } })
    world.route = { provider: 'my-gateway', model: 'gw-big' }
    const model = selectModelForRun('high_quality') as Row
    expect(model.id).toBe('gw-big')
    expect(model.contextWindow).toBe(900_000)
  })

  it('路由指向本地 Ollama 模型 → 构造为本地模型', () => {
    world.route = { provider: 'ollama', model: 'qwen2.5:7b' }
    const model = selectModelForRun('low_cost', ['llama3.2:1b']) as Row
    expect(model.id).toBe('qwen2.5:7b')
    expect(model.baseUrl).toBe(OLLAMA_OPENAI_BASE_URL)
  })

  it('路由只写了一半(缺 provider 或缺 model) → 当没有路由,走 settings 的 tier', () => {
    official('openai', ['gpt-mid', [1, 2]])
    world.keys.set('openai', 'sk-openai')
    use({ defaultProvider: 'openai', highQualityModel: 'gpt-mid' })
    world.route = { provider: 'anthropic' }
    expect(idOf(selectModelForRun('high_quality'))).toBe('gpt-mid')
    world.route = { model: 'claude-x' }
    expect(idOf(selectModelForRun('high_quality'))).toBe('gpt-mid')
  })

  it('路由解析不到时回落 settings 的 tier;tier 又是列不出模型的 Ollama → 报本地模型的错', () => {
    world.keys.set('openai', 'sk-openai')
    use({ defaultProvider: 'ollama' })
    world.route = { provider: 'openai', model: 'not-in-catalog' }
    expect(() => selectModelForRun('high_quality', [])).toThrow(/Ollama/)
  })
})

describe('最终兜底名单与随包的官方目录', () => {
  it('兜底名单里的三个模型在随包的官方目录里都还在(升级 pi-ai 后这一步不能悄悄烂掉)', async () => {
    const actual = await vi.importActual<typeof import('@earendil-works/pi-ai/compat')>(
      '@earendil-works/pi-ai/compat',
    )
    for (const [provider, modelId] of [
      ['anthropic', 'claude-haiku-4-5'],
      ['openai', 'gpt-4o-mini'],
      ['deepseek', 'deepseek-flash'],
    ]) {
      expect(actual.getModel(provider as never, modelId as never), `${provider}/${modelId}`).toBeTruthy()
    }
  })
})
