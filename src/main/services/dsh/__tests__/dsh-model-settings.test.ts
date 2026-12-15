import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureDshCatalogRoot, configureDshCatalogSource } from '../dsh-model-catalog'
import {
  configureDshModelSettings,
  DSH_CATALOG_WAIT_MS,
  dshModelAcceptsImages,
  getDshCurrentRoute,
  listDshModels,
  listDshProviders,
  selectDshRoute,
  syncDshProviderCredential,
} from '../dsh-model-settings'
import { getDshRuntimeState, resetDshRuntimeGate, setDshRuntimeGate } from '../dsh-runtime-gate'
import { configureDshCredentials } from '../provider-patch'
import { mergeUncataloguedRouteModel, readLlmProviders } from '../provider-profile-patch'

type GateResult = { ok: true; root: string } | { ok: false; error: string }

function deferredGate() {
  let resolve!: (value: GateResult) => void
  const promise = new Promise<GateResult>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const glm = {
  id: 'glm-5.3-flash',
  name: 'GLM-5.3-Flash',
  api: 'openai-completions',
  contextWindow: 128000,
  maxTokens: 16000,
  input: ['text'],
  supportsReasoning: true,
  costPerInputToken: 0,
  costPerOutputToken: 0,
  costCacheRead: 0,
  costCacheWrite: 0,
  baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
}

const mini = {
  id: 'MiniMax-M3.1-Flash',
  name: 'MiniMax-M3.1-Flash',
  api: 'anthropic-messages',
  contextWindow: 100000,
  maxTokens: 8000,
  input: ['text'],
  supportsReasoning: false,
  costPerInputToken: 1,
  costPerOutputToken: 1,
  costCacheRead: 0,
  costCacheWrite: 0,
  baseUrl: '',
}

describe('dsh-model-settings', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'eaa-dsh-models-'))
    configureDshModelSettings(dir)
    configureDshCredentials({
      listProviders: () => ['zai-coding-cn'],
      getApiKey: () => 'sk-test',
    })
    configureDshCatalogSource({
      listProviders: () => [
        { id: 'zai-coding-cn', name: 'Z.AI CN', supportsOAuth: false },
        { id: 'minimax-cn', name: 'MiniMax CN', supportsOAuth: false },
      ],
      listModels: (id) => {
        if (id === 'zai-coding-cn') return [glm]
        if (id === 'minimax-cn') return [mini]
        return []
      },
    })
  })

  afterEach(async () => {
    configureDshCatalogSource(null)
    configureDshCatalogRoot('')
    resetDshRuntimeGate()
    vi.useRealTimers()
    configureDshCredentials(null)
    configureDshModelSettings('')
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('lists providers from the DSH catalog and marks keystore keys', async () => {
    const providers = await listDshProviders()
    expect(providers.map((p) => p.id)).toEqual(['zai-coding-cn', 'minimax-cn'])
    expect(providers.find((p) => p.id === 'zai-coding-cn')?.hasApiKey).toBe(true)
    expect(providers.find((p) => p.id === 'minimax-cn')?.hasApiKey).toBe(false)
  })

  it('lists the clicked provider models from the DSH catalog', async () => {
    const models = await listDshModels('zai-coding-cn')
    expect(models).toHaveLength(1)
    expect(models[0]?.id).toBe('glm-5.3-flash')
    expect(models[0]?.providerId).toBe('zai-coding-cn')
  })

  // ---- 首次启动: 清单要等运行组件解压完(2026-12-15) ----
  // 真机复现: 全新安装第 5 秒进模型页, 清单是空的; 第 9 秒解压完, 页面也不恢复。

  it('运行组件还在解压: 列服务商等着, 解压完才读目录(不拿空目录当「没有服务商」', async () => {
    const gate = deferredGate()
    setDshRuntimeGate(gate.promise)

    let settled: unknown
    const pending = listDshProviders().then((list) => {
      settled = list
      return list
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBeUndefined()

    gate.resolve({ ok: true, root: dir })
    expect((await pending).map((p) => p.id)).toEqual(['zai-coding-cn', 'minimax-cn'])
  })

  it('运行组件还在解压: 列模型同样等着', async () => {
    const gate = deferredGate()
    setDshRuntimeGate(gate.promise)

    let settled = false
    const pending = listDshModels('zai-coding-cn').then((models) => {
      settled = true
      return models
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)

    gate.resolve({ ok: true, root: dir })
    expect((await pending).map((m) => m.id)).toEqual(['glm-5.3-flash'])
  })

  it('解压失败: 列服务商报出原因, 不回空清单', async () => {
    setDshRuntimeGate(
      Promise.resolve<GateResult>({ ok: false, error: '组件压缩包校验失败，请重新安装应用' }),
    )
    await expect(listDshProviders()).rejects.toThrow(
      '模型运行组件没有准备好：组件压缩包校验失败，请重新安装应用',
    )
    await expect(listDshModels('zai-coding-cn')).rejects.toThrow('组件压缩包校验失败')
  })

  it('解压一直没完(超过上限): 报「还在准备中」, 不回空清单; 上限是 3 分钟', async () => {
    expect(DSH_CATALOG_WAIT_MS).toBe(180_000)
    vi.useFakeTimers()
    setDshRuntimeGate(new Promise<GateResult>(() => {}))

    const pending = listDshProviders()
    const assertion = expect(pending).rejects.toThrow('还在准备中')
    await vi.advanceTimersByTimeAsync(DSH_CATALOG_WAIT_MS - 1000)
    // 上限之前还没回: 既没成功也没失败
    let done = false
    void pending.then(
      () => {
        done = true
      },
      () => {
        done = true
      },
    )
    await Promise.resolve()
    expect(done).toBe(false)

    await vi.advanceTimersByTimeAsync(1000)
    await assertion
  })

  it('解压失败后再列清单: 先再解一次; 这次成了就照常列, 还失败就报原因', async () => {
    let attempt = 0
    const retry = vi.fn(async () => {
      attempt += 1
      return attempt >= 2
        ? ({ ok: true, root: dir } as GateResult)
        : ({ ok: false, error: '组件解压失败：ENOSPC' } as GateResult)
    })
    setDshRuntimeGate(
      Promise.resolve<GateResult>({ ok: false, error: '组件解压失败：ENOSPC' }),
      retry,
    )

    // 第一次: 再解一次还是不行 → 报原因
    await expect(listDshProviders()).rejects.toThrow('组件解压失败：ENOSPC')
    expect(retry).toHaveBeenCalledTimes(1)
    // 第二次: 再解一次成了 → 照常列
    expect((await listDshProviders()).map((p) => p.id)).toEqual(['zai-coding-cn', 'minimax-cn'])
    expect(retry).toHaveBeenCalledTimes(2)
  })

  it('装配时没给「再解一次」的办法(只等结果): 失败就是失败, 不会凭空多出一次解压', async () => {
    setDshRuntimeGate(Promise.resolve<GateResult>({ ok: false, error: 'x' }))
    await expect(listDshModels('zai-coding-cn')).rejects.toThrow('模型运行组件没有准备好：x')
    expect(getDshRuntimeState()).toEqual({ state: 'failed', error: 'x' })
  })

  it('运行时就绪了但模型目录读不出来(不是注入的目录): 按失败报出来, 不回空清单', async () => {
    configureDshCatalogSource(null)
    configureDshCatalogRoot(dir) // 临时目录里没有 node_modules/@earendil-works/pi-ai
    await expect(listDshProviders()).rejects.toThrow('模型目录')
  })

  it('writes the current route back into the official profile document', async () => {
    expect(getDshCurrentRoute()).toBeNull()
    selectDshRoute({ provider: 'zai-coding-cn', model: 'glm-5.3-flash' })
    expect(getDshCurrentRoute()).toEqual({
      provider: 'zai-coding-cn',
      model: 'glm-5.3-flash',
      reasoningEffort: undefined,
    })
    const providers = readLlmProviders(dir)
    expect(providers['zai-coding-cn']).toMatchObject({
      apiKeyEnv: 'EAA_DSH_ZAI_CODING_CN_API_KEY',
    })
    expect(providers['zai-coding-cn'].models).toBeUndefined()
  })

  it('用户改名路由后，保存密钥把 apiKeyEnv 写进改名后的行', () => {
    configureDshCredentials({
      listProviders: () => ['zai-coding-cn'],
      getApiKey: () => 'sk-test',
      dshRoutes: () => ({ 'zai-coding-cn': 'my-gateway' }),
    })
    syncDshProviderCredential('zai-coding-cn')
    const providers = readLlmProviders(dir)
    expect(providers['my-gateway']).toMatchObject({
      apiKeyEnv: 'EAA_DSH_MY_GATEWAY_API_KEY',
    })
    expect(providers['zai-coding-cn']).toBeUndefined()
  })

  it('选择内建别名路由时，凭据写进 deepseek-official 行而不是 pi 旧名', () => {
    configureDshCredentials({
      listProviders: () => ['deepseek'],
      getApiKey: () => 'sk-test',
    })
    selectDshRoute({ provider: 'deepseek', model: 'deepseek-chat' })
    const providers = readLlmProviders(dir)
    expect(providers['deepseek-official']).toMatchObject({
      apiKeyEnv: 'EAA_DSH_DEEPSEEK_OFFICIAL_API_KEY',
    })
    expect(providers.deepseek).toBeUndefined()
  })

  it('只在官方目录标明接受图片时才算视觉模型', () => {
    expect(dshModelAcceptsImages('zai-coding-cn', 'glm-5.3-flash')).toBe(false)
    expect(dshModelAcceptsImages('minimax-cn', 'missing')).toBe(false)
    configureDshCatalogSource({
      listProviders: () => [],
      listModels: (id) => (id === 'zai-coding-cn' ? [{ ...glm, input: ['text', 'image'] }] : []),
    })
    expect(dshModelAcceptsImages('zai-coding-cn', 'glm-5.3-flash')).toBe(true)
  })

  it('目录没有的路由，profile 模型行声明 image 时也算视觉模型', async () => {
    mergeUncataloguedRouteModel(dir, 'my-gateway', {
      id: 'vl-model',
      input: ['text', 'image'],
    })
    expect(dshModelAcceptsImages('my-gateway', 'vl-model')).toBe(true)
    const models = await listDshModels('my-gateway')
    expect(models.find((m) => m.id === 'vl-model')?.supportsImage).toBe(true)
  })

  it('profile 模型行未声明图片时不猜视觉能力', async () => {
    mergeUncataloguedRouteModel(dir, 'my-gateway', { id: 'plain-model' })
    expect(dshModelAcceptsImages('my-gateway', 'plain-model')).toBe(false)
    const models = await listDshModels('my-gateway')
    expect(models.find((m) => m.id === 'plain-model')?.supportsImage).toBe(false)
  })

  it('目录外的模型用保守默认窗口，不猜 1M/128K（与自定义模型口径一致）', async () => {
    mergeUncataloguedRouteModel(dir, 'my-gateway', { id: 'unknown-model' })
    const models = await listDshModels('my-gateway')
    const m = models.find((x) => x.id === 'unknown-model')
    expect(m?.contextWindow).toBe(32768)
    expect(m?.maxOutputTokens).toBe(4096)
  })

  it('目录里有的模型仍用目录值，不被保守默认覆盖', async () => {
    const models = await listDshModels('zai-coding-cn')
    const m = models.find((x) => x.id === 'glm-5.3-flash')
    expect(m?.contextWindow).toBe(128000)
    expect(m?.maxOutputTokens).toBe(16000)
  })

  describe('应用里存的自定义模型（settings.models.customModels）', () => {
    const MY_VL = {
      id: 'my-vl-model',
      name: 'My VL Model',
      contextWindow: 64000,
      maxOutputTokens: 8000,
      supportsReasoning: true,
      supportsImage: true,
      costPerInputToken: 0.5,
      costPerOutputToken: 1.5,
      api: 'openai-completions',
      baseUrl: 'https://gw.example/v1',
    }
    /** 重装凭据源：带上 settings.models 这一片 */
    function withCustomModels(customModels: Record<string, unknown[]>) {
      configureDshCredentials({
        listProviders: () => ['zai-coding-cn'],
        getApiKey: () => 'sk-test',
        modelsSettings: () => ({ customModels }) as never,
      })
    }

    it('刚添加、还没被钉进 profile 的自定义模型也列出来，标成自定义', async () => {
      withCustomModels({ 'zai-coding-cn': [MY_VL] })
      const models = await listDshModels('zai-coding-cn')
      expect(models.find((m) => m.id === 'my-vl-model')).toMatchObject({
        providerId: 'zai-coding-cn',
        isCustom: true,
        name: 'My VL Model',
        api: 'openai-completions',
        contextWindow: 64000,
        maxOutputTokens: 8000,
        supportsReasoning: true,
        supportsImage: true,
        costPerInputToken: 0.5,
        costPerOutputToken: 1.5,
        baseUrl: 'https://gw.example/v1',
      })
      // 目录里的模型照旧，没有被挤掉
      expect(models.map((m) => m.id).sort()).toEqual(['glm-5.3-flash', 'my-vl-model'])
      expect(models.find((m) => m.id === 'glm-5.3-flash')?.isCustom).toBeUndefined()
    })

    it('同一个模型已经被运行时钉进 profile 时不重复列出', async () => {
      mergeUncataloguedRouteModel(dir, 'zai-coding-cn', { id: 'my-vl-model' })
      withCustomModels({ 'zai-coding-cn': [MY_VL] })
      const models = await listDshModels('zai-coding-cn')
      expect(models.filter((m) => m.id === 'my-vl-model')).toHaveLength(1)
    })

    it('和目录模型同一条的自定义条目不盖目录（目录优先，行为不变）', async () => {
      withCustomModels({ 'zai-coding-cn': [{ ...MY_VL, id: 'glm-5.3-flash', contextWindow: 1 }] })
      const models = await listDshModels('zai-coding-cn')
      expect(models.filter((m) => m.id === 'glm-5.3-flash')).toHaveLength(1)
      expect(models.find((m) => m.id === 'glm-5.3-flash')?.contextWindow).toBe(128000)
    })

    it('缺字段或数字不合法的自定义条目用保守默认；没有 id 的条目丢掉', async () => {
      withCustomModels({
        'zai-coding-cn': [
          { id: 'bare-model' },
          {
            id: 'bad-numbers',
            contextWindow: 0,
            maxOutputTokens: -5,
            costPerInputToken: Number.NaN,
          },
          { name: 'no id' },
          null as never,
          'junk' as never,
        ],
      })
      const models = await listDshModels('zai-coding-cn')
      expect(models.map((m) => m.id).sort()).toEqual(['bad-numbers', 'bare-model', 'glm-5.3-flash'])
      expect(models.find((m) => m.id === 'bare-model')).toMatchObject({
        name: 'bare-model',
        contextWindow: 32768,
        maxOutputTokens: 4096,
        supportsImage: false,
        isCustom: true,
      })
      expect(models.find((m) => m.id === 'bad-numbers')).toMatchObject({
        contextWindow: 32768,
        maxOutputTokens: 4096,
        costPerInputToken: 0,
      })
    })

    it('设置读不到时照旧只列目录与 profile', async () => {
      configureDshCredentials({
        listProviders: () => ['zai-coding-cn'],
        getApiKey: () => 'sk-test',
        modelsSettings: () => {
          throw new Error('settings unreadable')
        },
      })
      const models = await listDshModels('zai-coding-cn')
      expect(models.map((m) => m.id)).toEqual(['glm-5.3-flash'])
    })

    it('只在自定义模型里出现的服务商也列出来；模型数把自定义的算进去', async () => {
      withCustomModels({
        'zai-coding-cn': [MY_VL],
        'my-gateway': [{ id: 'a' }, { id: 'b' }],
      })
      const providers = await listDshProviders()
      expect(providers.find((p) => p.id === 'my-gateway')).toMatchObject({
        name: 'my-gateway',
        modelCount: 2,
        hasApiKey: false,
      })
      expect(providers.find((p) => p.id === 'zai-coding-cn')?.modelCount).toBe(2)
      const models = await listDshModels('my-gateway')
      expect(models.map((m) => m.id).sort()).toEqual(['a', 'b'])
    })

    it('批改问「收不收图片」时，还没钉进 profile 的自定义模型按设置里声明的算', () => {
      withCustomModels({ 'zai-coding-cn': [MY_VL, { id: 'plain-custom' }] })
      expect(dshModelAcceptsImages('zai-coding-cn', 'my-vl-model')).toBe(true)
      expect(dshModelAcceptsImages('zai-coding-cn', 'plain-custom')).toBe(false)
      // 目录模型仍然只认官方目录
      expect(dshModelAcceptsImages('zai-coding-cn', 'glm-5.3-flash')).toBe(false)
    })
  })
})
