// =============================================================
// 教师「模型 / 对话选择器」的 DSH 数据面
//
// 源是官方 llm-pi-ai 目录（随包运行时的 pi-ai catalog）+ 官方 profile 层
// （llm-pi-ai providers、agent-default-model）。密钥仍在应用 keystore，
// 只把 apiKeyEnv 变量名写进 DSH。读写都走这份文档，不再把 EAA/pi 目录
// 当作源再事后打进 DSH。
// =============================================================

import { providerDisplayName } from '@shared/provider-labels'
import type { ModelInfo, ProviderInfo } from '@shared/types'
import {
  type DshCatalogModel,
  ensureDshCatalogReady,
  getDshCatalogSource,
  isDshCatalogInjected,
} from './dsh-model-catalog'
import { retryDshRuntime, waitForDshRuntimeReady } from './dsh-runtime-gate'
import {
  dshCredentialEnvName,
  dshRouteKey,
  envKeyedProviders,
  modelsSlice,
  providersWithKeys,
} from './provider-patch'
import {
  type DshDefaultModelSelection,
  mergeLlmProviderCredentials,
  readDefaultModelSelection,
  readLlmProviders,
  writeDefaultModelSelection,
} from './provider-profile-patch'

export type { DshDefaultModelSelection }

let sdkProfileDir = ''

/** 由 configureDshRuntime 注入：dsh-sdk-home/profiles/sdk */
export function configureDshModelSettings(profileDir: string): void {
  sdkProfileDir = profileDir
}

export function getDshSdkProfileDir(): string {
  return sdkProfileDir
}

/**
 * 列服务商 / 列模型等「随包运行组件解压完」的上限。
 * 打包态的官方模型目录在首次启动才从随包 zip 解出来(app-lifecycle),解压完之前读到的
 * 是空目录——2026-12-15 真机复现:全新安装第 5 秒进模型页,「没有匹配的服务商」,
 * 第 9 秒解压完页面也不恢复。SSD + 内存盘约 10 秒;机械盘加杀毒逐文件扫描要慢得多。
 * 留上限是怕解压挂死:到点回一句「还在准备中」,界面给「重试」,不让人干等。
 */
export const DSH_CATALOG_WAIT_MS = 180_000

/** 等运行组件就绪;失败 / 超时都报出原因,不拿空目录当「没有服务商」 */
async function awaitDshRuntimeForCatalog(): Promise<void> {
  let state = await waitForDshRuntimeReady(DSH_CATALOG_WAIT_MS)
  if (state.state === 'failed') {
    // 上一次解压失败:先再解一次,界面上的「重试」才真的能成(磁盘满后腾出了空间、组件包被杀毒扣下后放回来)
    const again = retryDshRuntime()
    if (again) state = await again
  }
  if (state.state === 'idle' || state.state === 'ready') return
  if (state.state === 'failed') throw new Error(`模型运行组件没有准备好：${state.error}`)
  throw new Error('模型运行组件还在准备中（首次启动要解压一次），请稍后点「重试」')
}

function keyedProviderIds(): Set<string> {
  return new Set([...providersWithKeys(), ...envKeyedProviders()])
}

/** 应用自己存的一条自定义模型（settings.models.customModels[providerId] 的一项） */
interface StoredCustomModel {
  id: string
  name?: string
  contextWindow?: number
  maxOutputTokens?: number
  supportsReasoning?: boolean
  supportsImage?: boolean
  costPerInputToken?: number
  costPerOutputToken?: number
  api?: string
  baseUrl?: string
}

/**
 * 应用里给这家服务商存的自定义模型。它们存在 settings 里，只有被运行时「钉」进
 * 官方 profile 之后才会出现在 profile 的模型行里——刚添加的那一会儿两边对不上。
 * 设置文件是外部数据：不是对象、没有 id 的条目直接丢掉。
 */
function storedCustomModels(providerId: string): StoredCustomModel[] {
  const entries = modelsSlice()?.customModels?.[providerId]
  if (!Array.isArray(entries)) return []
  return entries.filter(
    (entry): entry is StoredCustomModel =>
      !!entry &&
      typeof entry === 'object' &&
      typeof (entry as { id?: unknown }).id === 'string' &&
      (entry as { id: string }).id.length > 0,
  )
}

function profileModelIds(route: Record<string, unknown>): string[] {
  const ids: string[] = []
  if (Array.isArray(route.models)) {
    for (const row of route.models) {
      if (row && typeof row === 'object' && typeof (row as { id?: unknown }).id === 'string') {
        ids.push((row as { id: string }).id)
      }
    }
  }
  if (route.modelOverrides && typeof route.modelOverrides === 'object') {
    ids.push(...Object.keys(route.modelOverrides as Record<string, unknown>))
  }
  return ids
}

/**
 * 设置里的自定义模型 → 模型信息。与 profile 行的口径一致：目录里没有的用保守默认
 * （32768 / 4096）；id 与目录模型相同的字段缺省时沿用目录值。
 */
function storedCustomModelInfo(
  entry: StoredCustomModel,
  providerId: string,
  catalog: DshCatalogModel[],
  routeBase: string,
): ModelInfo {
  const base = catalog.find((m) => m.id === entry.id)
  return {
    id: entry.id,
    name: entry.name || base?.name || entry.id,
    providerId,
    api: entry.api || base?.api || 'openai-completions',
    contextWindow: positive(entry.contextWindow, base?.contextWindow ?? 32768),
    maxOutputTokens: positive(entry.maxOutputTokens, base?.maxTokens ?? 4096),
    costPerInputToken: nonNegative(entry.costPerInputToken, base?.costPerInputToken ?? 0),
    costPerOutputToken: nonNegative(entry.costPerOutputToken, base?.costPerOutputToken ?? 0),
    costCacheRead: base?.costCacheRead ?? 0,
    costCacheWrite: base?.costCacheWrite ?? 0,
    supportsReasoning: entry.supportsReasoning ?? false,
    supportsImage: entry.supportsImage ?? false,
    reasoningLevels: base?.reasoningLevels,
    baseUrl: entry.baseUrl || base?.baseUrl || routeBase,
    isCustom: true,
  }
}

/** 设置里的数字是外部数据：不是正的有限数就用回退值 */
function positive(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function nonNegative(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

export async function listDshProviders(): Promise<ProviderInfo[]> {
  await awaitDshRuntimeForCatalog()
  const catalog = await ensureDshCatalogReady()
  const catalogProviders = catalog.listProviders()
  const profile = sdkProfileDir ? readLlmProviders(sdkProfileDir) : {}
  const keyed = keyedProviderIds()
  const seen = new Set<string>()
  const out: ProviderInfo[] = []

  const add = (id: string, name: string, modelCount: number, extras?: Partial<ProviderInfo>) => {
    if (!id || seen.has(id)) return
    seen.add(id)
    const route = profile[id] ?? {}
    const models = Array.isArray(route.models) ? route.models.length : 0
    const catalogModels = catalog.listModels(id)
    let count = modelCount || models || catalogModels.length
    // 设置里的自定义模型还没被钉进 profile 时不在上面的数里，按 id 补进去
    const counted = new Set([...catalogModels.map((m) => m.id), ...profileModelIds(route)])
    for (const entry of storedCustomModels(id)) {
      if (!counted.has(entry.id)) {
        counted.add(entry.id)
        count += 1
      }
    }
    const hasFree = catalogModels.some(
      (m) => m.costPerInputToken === 0 && m.costPerOutputToken === 0,
    )
    out.push({
      id,
      name: providerDisplayName(id, name),
      supportsOAuth: extras?.supportsOAuth ?? false,
      hasApiKey: keyed.has(id) || keyed.has(dshRouteKey(id)),
      modelCount: count,
      customBaseUrl: typeof route.baseURL === 'string' ? route.baseURL : extras?.customBaseUrl,
      hasFreeModels: hasFree || extras?.hasFreeModels,
    })
  }

  for (const p of catalogProviders) {
    add(p.id, p.name, catalog.listModels(p.id).length, {
      supportsOAuth: p.supportsOAuth,
      customBaseUrl: p.baseUrl,
    })
  }
  for (const id of Object.keys(profile)) {
    const row = profile[id]
    const display = typeof row.displayName === 'string' && row.displayName ? row.displayName : id
    add(id, display, Array.isArray(row.models) ? row.models.length : 0)
  }
  // 只在设置里有自定义模型的服务商（目录和 profile 都还没有它）也列出来
  for (const [id, entries] of Object.entries(modelsSlice()?.customModels ?? {})) {
    if (Array.isArray(entries) && entries.length > 0) add(id, id, 0)
  }
  // 运行时就绪了却一家都没有:随包目录随包 42 家,空的不是「没数据」,是目录没读出来
  // (文件缺失或加载失败,上面已打过 warn)。报出来,界面才不会画「没有匹配的服务商」。
  if (out.length === 0 && !isDshCatalogInjected()) {
    throw new Error('模型目录没有读出来，请点「重试」；还不行请重新安装应用')
  }
  return out
}

export async function listDshModels(providerId: string): Promise<ModelInfo[]> {
  if (!providerId) return []
  await awaitDshRuntimeForCatalog()
  const catalog = await ensureDshCatalogReady()
  const catalogModels = catalog.listModels(providerId)
  const profile = sdkProfileDir ? readLlmProviders(sdkProfileDir) : {}
  const route = profile[providerId] ?? {}
  const overrides =
    route.modelOverrides &&
    typeof route.modelOverrides === 'object' &&
    !Array.isArray(route.modelOverrides)
      ? (route.modelOverrides as Record<string, Record<string, unknown>>)
      : {}
  const explicit = Array.isArray(route.models) ? (route.models as Record<string, unknown>[]) : null
  const routeBase =
    typeof route.baseURL === 'string' && route.baseURL
      ? route.baseURL
      : catalog.listProviders().find((p) => p.id === providerId)?.baseUrl || ''

  const byId = new Map<string, ModelInfo>()
  const source =
    explicit && explicit.length > 0
      ? explicit.map((row) => mergeModelRow(row, catalogModels, routeBase, providerId))
      : catalogModels.map((m) => toModelInfo(m, providerId, routeBase))
  for (const model of source) {
    if (model) byId.set(model.id, model)
  }
  for (const [id, over] of Object.entries(overrides)) {
    const base = byId.get(id) ?? catalogModels.find((m) => m.id === id)
    const merged = mergeModelRow(
      { id, ...(base ? modelToRow(base) : {}), ...over },
      catalogModels,
      routeBase,
      providerId,
    )
    if (merged) byId.set(id, merged)
  }
  // 应用里刚添加的自定义模型：要等运行时把它钉进 profile 才会有上面那些行。
  // 不在这里补上，「添加模型」成功了表里却没有它，对话的下拉里也选不到。
  // 只补还没有的 id——目录里的模型与已经钉进 profile 的行照旧。
  for (const entry of storedCustomModels(providerId)) {
    if (byId.has(entry.id)) continue
    byId.set(entry.id, storedCustomModelInfo(entry, providerId, catalogModels, routeBase))
  }
  return [...byId.values()]
}

export function getDshCurrentRoute(): DshDefaultModelSelection | null {
  if (!sdkProfileDir) return null
  return readDefaultModelSelection(sdkProfileDir)
}

/**
 * 这个模型是否接受图片：先看官方目录，目录没有时看 profile 模型行的
 * input 声明（自建网关的视觉模型由教师/同步写入）。两处都没有就不猜。
 */
export function dshModelAcceptsImages(providerId: string, modelId: string): boolean {
  if (!providerId || !modelId) return false
  const model = getDshCatalogSource()
    .listModels(providerId)
    .find((item) => item.id === modelId)
  if (model) return model.input.includes('image')
  // 应用里存的自定义模型按教师声明的算（它还没被钉进 profile 时，profile 里没有这一行）
  const stored = storedCustomModels(providerId).find((entry) => entry.id === modelId)
  if (stored) return stored.supportsImage === true
  if (!sdkProfileDir) return false
  const route = readLlmProviders(sdkProfileDir)[providerId]
  const rows = Array.isArray(route?.models) ? (route.models as Record<string, unknown>[]) : []
  const row = rows.find((item) => item && item.id === modelId)
  return Array.isArray(row?.input) && row.input.includes('image')
}

/**
 * 对话选择器 / 模型页写入当前路由：官方 agent-default-model + 如有密钥则声明 llm-pi-ai 路由。
 */
export function selectDshRoute(selection: DshDefaultModelSelection): DshDefaultModelSelection {
  if (!sdkProfileDir) {
    throw new Error('DSH sdk profile 尚未装配，无法写入当前模型')
  }
  if (!selection.provider || !selection.model) {
    throw new Error('选择模型需要 provider 与 model')
  }
  const keyed = keyedProviderIds()
  const route = dshRouteKey(selection.provider)
  if (keyed.has(selection.provider) || keyed.has(route)) {
    // 行键必须与运行时声明的路由一致（含用户改名与 deepseek-official 别名），
    // 否则 apiKeyEnv 落在旧名字的行上，initialize 仍报缺凭据。
    mergeLlmProviderCredentials(sdkProfileDir, {
      [route]: { apiKeyEnv: dshCredentialEnvName(route) },
    })
  }
  writeDefaultModelSelection(sdkProfileDir, selection)
  return selection
}

/** 密钥写入 keystore 后，把对应 apiKeyEnv 同步进 profile（不覆盖其它字段）。 */
export function syncDshProviderCredential(providerId: string): void {
  if (!sdkProfileDir || !providerId) return
  const route = dshRouteKey(providerId)
  mergeLlmProviderCredentials(sdkProfileDir, {
    [route]: { apiKeyEnv: dshCredentialEnvName(route) },
  })
}

/** 启动子进程时：只把已有密钥的 apiKeyEnv 合并进 profile，不重写 DSH 目录字段。 */
export function syncDshCredentialRoutes(
  profileDir: string,
  credentials: Record<string, { apiKeyEnv?: string }>,
): string {
  return mergeLlmProviderCredentials(profileDir, credentials)
}

function toModelInfo(model: DshCatalogModel, providerId: string, baseUrl: string): ModelInfo {
  return {
    id: model.id,
    name: model.name,
    providerId,
    api: model.api,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxTokens,
    costPerInputToken: model.costPerInputToken,
    costPerOutputToken: model.costPerOutputToken,
    costCacheRead: model.costCacheRead,
    costCacheWrite: model.costCacheWrite,
    supportsReasoning: model.supportsReasoning,
    supportsImage: model.input.includes('image'),
    reasoningLevels: model.reasoningLevels,
    baseUrl: model.baseUrl || baseUrl,
  }
}

function modelToRow(model: DshCatalogModel | ModelInfo): Record<string, unknown> {
  if ('maxTokens' in model) {
    return {
      id: model.id,
      name: model.name,
      api: model.api,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
    }
  }
  return {
    id: model.id,
    name: model.name,
    api: model.api,
    contextWindow: model.contextWindow,
    maxTokens: model.maxOutputTokens,
  }
}

function mergeModelRow(
  row: Record<string, unknown>,
  catalog: DshCatalogModel[],
  routeBase: string,
  providerId: string,
): ModelInfo | null {
  const id = typeof row.id === 'string' ? row.id : ''
  if (!id) return null
  const base = catalog.find((m) => m.id === id)
  const name = typeof row.name === 'string' && row.name ? row.name : base?.name || id
  const api = typeof row.api === 'string' && row.api ? row.api : base?.api || 'openai-completions'
  // 目录没有这个模型时用保守默认，与 pi-ai/model-utils.resolveModel、
  // buildCustomModelInfos 的自定义模型口径一致（32768/4096）。此前猜 1M/128K
  // 会让压缩阈值虚高（≈896K），真实窗口先在 API 侧 400 超限 —— 保守小值只是
  // 「压缩提前」（安全），保守大值是「上下文超限」（致命）。
  const contextWindow =
    typeof row.contextWindow === 'number' ? row.contextWindow : (base?.contextWindow ?? 32768)
  const maxTokens =
    typeof row.maxTokens === 'number'
      ? row.maxTokens
      : typeof row.maxOutputTokens === 'number'
        ? row.maxOutputTokens
        : (base?.maxTokens ?? 4096)
  return {
    id,
    name,
    providerId,
    api,
    contextWindow,
    maxOutputTokens: maxTokens,
    costPerInputToken: base?.costPerInputToken ?? 0,
    costPerOutputToken: base?.costPerOutputToken ?? 0,
    costCacheRead: base?.costCacheRead ?? 0,
    costCacheWrite: base?.costCacheWrite ?? 0,
    supportsReasoning:
      typeof row.supportsReasoning === 'boolean'
        ? row.supportsReasoning
        : (base?.supportsReasoning ?? false),
    supportsImage: Array.isArray(row.input)
      ? row.input.includes('image')
      : (base?.input.includes('image') ?? false),
    reasoningLevels: base?.reasoningLevels,
    baseUrl:
      typeof row.baseURL === 'string' && row.baseURL ? row.baseURL : base?.baseUrl || routeBase,
    isCustom: !base,
  }
}

export function getDshCatalogSnapshot(): ReturnType<typeof getDshCatalogSource> {
  return getDshCatalogSource()
}
