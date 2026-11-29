// =============================================================
// Agent 模型选择层 — selectModel/ApiKey 解析/续跑常量
// 从 agent-service.ts 抽出。
// 这些函数不依赖 AgentService 的 this 状态,只读 settingsService 等单例
// + pi-ai 静态注册表,可纯函数测试。
//
// P0-2/P1-1/P1-2 重构:
//   - 删除 resolveCustomModel(与 pi-ai/model-utils.resolveModel 的平行副本,缺 ollama 分支),
//     统一 import resolveModel
//   - safeCostScore 与 pi-ai-helpers.costScore 是同一实现,保留旧名 re-export
//   - resolveApiKey 委托 piAIService.getApiKey(keystore + env 同源解析)
//   - hasApiKey 对 ollama 等本地 keyless provider 始终返回 true;
//     selectModel 支持从 ollama 已安装模型列表中按 tier 自动选择
// =============================================================

import { getModel, getModels, getProviders } from '@earendil-works/pi-ai/compat'
import type { Api, Model } from '@main/services/llm-contracts'
import { errText } from '../utils/err-text'
import { getDshCurrentRoute } from './dsh/dsh-model-settings'
// KEYLESS_PROVIDERS 从 ollama/constants 导入(定义单一来源;ollama-service 入口会拉入 electron)
import { KEYLESS_PROVIDERS } from './ollama/constants'
import { buildOllamaModel, parseOllamaParamB, resolveModel } from './pi-ai/model-utils'
import { costScore } from './pi-ai-helpers'
import { piAIService } from './pi-ai-service'
import { settingsService } from './settings-service'

/** 模型提前结束时最多续跑次数 */
export const MAX_CONTINUATIONS = 5
/**
 * 输出少于此字符数且轮次不足时触发续跑。
 * M1 修复(2026-08-28 智能轮): 原 200 — 教师问"今天星期几"级别的短回答(50~150 字)
 * 也会触发续跑,系统注入"至少还需 N 轮"的指令逼模型凑轮次/编造工具调用。
 * 收敛到 50: 低于此值几乎必然是截断/空回(真正需要续跑的信号);
 * 合法短回答不再被打扰。
 */
export const MIN_OUTPUT_CHARS = 50
/** 轮次少于此数时触发续跑 */
export const MIN_TURN_COUNT = 3

// P1-2: safeCostScore 与 pi-ai-helpers.costScore 是同一实现(NaN 防御的 input+output 之和),
// 保留旧名 re-export 兼容既有引用(内部直接使用 costScore)
export { costScore as safeCostScore } from './pi-ai-helpers'

/**
 * 判断 provider 是否可用(有 API key 或本地 keyless)。
 * ollama 等本地 keyless provider 不需要 apiKey,视为始终可用
 * (与 listProviders 对 ollama 标记 hasApiKey: true 的语义一致)。
 */
export function hasApiKey(provider: string): boolean {
  if (KEYLESS_PROVIDERS.has(provider)) return true
  return !!resolveApiKey(provider)
}

/**
 * 根据 modelTier 选择模型(支持自定义 provider + API key 验证)
 * Bug-1 修复: 此前 tier 路径不读用户自定义配置(如 900K contextWindow),选了 tier 标签
 *   却命中 static 注册表(默认 32K)
 * R2-10 修复: 调换优先级为 tier 专属优先 + defaultModel 兜底 — 否则用户设过默认
 *   模型后双 tier 同模型,逐 agent 的 model_tier 名存实亡;contextWindow 继承经由
 *   resolveModel/customModels 同一路径实现,不再依赖 defaultModel 元数据补齐
 *
 * @param ollamaInstalledModelIds ollama 等本地 keyless provider 的已安装模型 id 列表
 *   (由调用方异步预取 ollamaService.listModels() 后注入;selectModel 是同步纯函数无法内部 await)
 */
/**
 * 对话发送路径：优先用教师在选择器里写入的官方 DSH 当前路由
 *（agent-default-model / getDshCurrentRoute），与 picker 数据双通。
 * 没有 DSH 路由、或该路由在目录里解析不到时，再退回 settings 的 tier 选择。
 * 不另建一份平行目录。
 */
export function selectModelForRun(
  tier: 'high_quality' | 'low_cost',
  ollamaInstalledModelIds?: string[],
): Model<Api> {
  const route = getDshCurrentRoute()
  if (route?.provider && route?.model) {
    const providerId = route.provider
    const modelId = route.model
    // batch107: 路由 provider 须有 key(与 selectModel 对称) — 教师删 key
    // 后原直返路由模型撞认证错,而非回落默认 provider。
    if (!hasApiKey(providerId)) {
      console.warn(
        `[AgentService] selectModel: DSH route provider ${providerId} has no API key; falling back to settings tier`,
      )
      return selectModel(tier, ollamaInstalledModelIds)
    }
    const staticModel = getModel(
      providerId as Parameters<typeof getModel>[0],
      modelId as Parameters<typeof getModel>[1],
    )
    if (staticModel) {
      console.log(`[AgentService] selectModel: using DSH route ${providerId}/${modelId}`)
      return staticModel
    }
    const resolved = resolveModel(providerId, modelId)
    if (resolved) {
      console.log(`[AgentService] selectModel: using DSH route (resolved) ${providerId}/${modelId}`)
      return resolved
    }
    console.warn(
      `[AgentService] selectModel: DSH route ${providerId}/${modelId} is not in the official catalog; falling back to settings tier`,
    )
  }
  return selectModel(tier, ollamaInstalledModelIds)
}

export function selectModel(
  tier: 'high_quality' | 'low_cost',
  ollamaInstalledModelIds?: string[],
): Model<Api> {
  const settings = settingsService.getSettings()
  const providerId = settings.models.defaultProvider
  // R2-10 修复 tier 名存实亡: 此前 defaultModel 第一优先,用户设过默认模型后
  // high_quality 与 low_cost 选出的是同一个模型, agents.yaml 的 model_tier 全部失效。
  // 现改为 tier 专属优先,defaultModel 兜底;两者都走 resolveModel/customModels 路径,
  // 因此用户自定义的 contextWindow(如 900K)经 tier 字段配置后依然生效。
  const tierModel =
    tier === 'high_quality' ? settings.models.highQualityModel : settings.models.lowCostModel
  const modelId = tierModel || settings.models.defaultModel

  console.log(
    `[AgentService] selectModel: tier=${tier} provider=${providerId} model=${modelId} (tier 专属优先, defaultModel 兜底; contextWindow 经 resolveModel/customModels 继承)`,
  )

  // 1. 尝试使用配置的具体模型（静态注册表 + ollama/自定义模型回退）
  if (modelId && providerId && hasApiKey(providerId)) {
    // 1a. 静态注册表（注意：getModel 找不到时返回 undefined，不抛异常）
    const staticModel = getModel(
      providerId as Parameters<typeof getModel>[0],
      modelId as Parameters<typeof getModel>[1],
    )
    if (staticModel) {
      console.log(`[AgentService] selectModel: using static model ${providerId}/${modelId}`)
      return staticModel
    }
    // 1b. ollama/自定义模型 — 统一走 pi-ai/model-utils.resolveModel
    // (P0-2: 删除平行副本 resolveCustomModel,补齐 ollama 本地模型分支)
    const resolved = resolveModel(providerId, modelId)
    if (resolved) {
      console.log(
        `[AgentService] selectModel: using resolved (custom/local) model ${providerId}/${modelId}`,
      )
      return resolved
    }
  } else if (modelId && providerId) {
    console.log(
      `[AgentService] selectModel: configured provider ${providerId} has no API key, skipping`,
    )
  }

  // 2. ollama 等本地 keyless provider 的 tier 自动选择:
  // 不在 pi-ai 静态注册表(getModels 会抛错),改从调用方预取的已安装列表中挑选。
  // H5 修复(2026-08-28 智能轮): 本地模型 cost 全为 0,原"按 cost reduce"在相等时
  // 保留第一个 → 两个 tier 永远选同一个,agents.yaml 的 model_tier 对本地用户名存实亡。
  // 改按模型名解析的参数规模(b 数)排序: high_quality → 最大,low_cost → 最小;
  // 解析不出规模时按 8(主流默认档)参与排序。
  if (providerId && KEYLESS_PROVIDERS.has(providerId) && hasApiKey(providerId)) {
    const installed = ollamaInstalledModelIds ?? []
    if (installed.length > 0) {
      const localModels = installed.map((id) => buildOllamaModel(id))
      const paramB = (m: Model<Api>) => parseOllamaParamB(m.id) ?? 8
      const selected =
        tier === 'high_quality'
          ? localModels.reduce((best, m) => (paramB(m) > paramB(best) ? m : best))
          : localModels.reduce((smallest, m) => (paramB(m) < paramB(smallest) ? m : smallest))
      console.log(
        `[AgentService] selectModel: using local provider ${providerId} auto-selected ${selected.id} (param≈${paramB(selected)}b, tier=${tier}, candidates=${installed.join(',')})`,
      )
      return selected
    }
    // 默认服务商是教师明确选的本地模型:列不出模型(Ollama 没启动 / 没下载模型)时就地报清楚。
    // 不能再往下扫云端服务商 —— 教师选本地是为了学生数据不出机器,悄悄改走云端
    // 既违背这个选择又按云端计费;没有云端 key 时原来报的「去配 API key」也答非所问。
    console.warn(
      `[AgentService] selectModel: local provider ${providerId} has no installed models; stopping instead of falling through to cloud providers`,
    )
    throw new Error(
      `本地模型服务没有可用的模型（${providerId}）：Ollama 可能没有启动，或还没有下载模型。` +
        '请先启动 Ollama 并下载至少一个模型，或在「模型」页更换默认服务商。',
    )
  }

  // 3. 尝试默认 provider 的任意可用模型（含自定义模型）
  if (providerId && hasApiKey(providerId)) {
    // 3a. 静态模型
    try {
      const models = getModels(providerId as Parameters<typeof getModels>[0])
      if (models.length > 0) {
        const selected =
          tier === 'high_quality'
            ? models.reduce((best, m) => (costScore(m) > costScore(best) ? m : best))
            : models.reduce((cheapest, m) => (costScore(m) < costScore(cheapest) ? m : cheapest))
        console.log(
          `[AgentService] selectModel: using provider ${providerId} auto-selected ${selected.id}`,
        )
        return selected
      }
    } catch (err) {
      // 静态模型查找失败（如自定义 provider），继续尝试自定义模型
      console.warn(
        `[AgentService] getModels threw for default provider "${providerId}" (will try custom models):`,
        errText(err),
      )
    }

    // 3b. 自定义模型列表
    const customModels = settings.models.customModels?.[providerId]
    if (customModels && customModels.length > 0) {
      const cm = customModels[0]
      const resolved = resolveModel(providerId, cm.id)
      if (resolved) {
        console.log(`[AgentService] selectModel: using first custom model ${providerId}/${cm.id}`)
        return resolved
      }
    }
  }

  // 4. 遍历所有已配置 API key 的 provider（静态 + 自定义）
  console.log('[AgentService] selectModel: falling back to scanning all providers with API keys')
  // 教师配了自定义模型的服务商(自建网关)不一定在官方目录里,也要进扫描范围;
  // 原来只扫 getProviders(),这样的服务商有 key 有模型却报「没有可用模型」。
  const allProviderIds = [
    ...new Set([...getProviders(), ...Object.keys(settings.models.customModels ?? {})]),
  ]
  for (const pid of allProviderIds) {
    if (!hasApiKey(pid)) continue
    // 4a. 先尝试静态模型
    try {
      const models = getModels(pid as Parameters<typeof getModels>[0])
      if (models.length > 0) {
        const selected =
          tier === 'high_quality'
            ? models.reduce((best, m) => (costScore(m) > costScore(best) ? m : best))
            : models.reduce((cheapest, m) => (costScore(m) < costScore(cheapest) ? m : cheapest))
        console.log(`[AgentService] selectModel: fallback to ${pid}/${selected.id}`)
        return selected
      }
    } catch (err) {
      // continue — 该 provider 可能是自定义 provider,静态注册表查不到
      console.warn(
        `[AgentService] getModels threw for provider "${pid}" during fallback scan:`,
        errText(err),
      )
    }

    // 4b. 也检查该 provider 的自定义模型
    const customModels = settings.models.customModels?.[pid]
    if (customModels && customModels.length > 0) {
      const cm = customModels[0]
      const resolved = resolveModel(pid, cm.id)
      if (resolved) {
        console.log(`[AgentService] selectModel: fallback to custom ${pid}/${cm.id}`)
        return resolved
      }
    }
  }

  // 5. 最终回退：尝试常见模型（仅当有对应 API key 时）
  const fallbacks: Array<[string, string]> = [
    ['anthropic', 'claude-haiku-4-5'],
    ['openai', 'gpt-4o-mini'],
    ['deepseek', 'deepseek-flash'],
  ]
  for (const [p, m] of fallbacks) {
    if (!hasApiKey(p)) continue
    const model = getModel(p as Parameters<typeof getModel>[0], m as Parameters<typeof getModel>[1])
    if (model) {
      console.log(`[AgentService] selectModel: last-resort fallback to ${p}/${m}`)
      return model
    }
  }

  throw new Error(
    'No model available with a configured API key. Please add an API key in Model Management.',
  )
}

/** 获取 API Key — 委托 piAIService.getApiKey(keystore + 环境变量同源解析,避免重复实现) */
export function resolveApiKey(provider: string): string | undefined {
  return piAIService.getApiKey(provider)
}
