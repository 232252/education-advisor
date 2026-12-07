import type { ModelThinkingLevel } from '@main/services/llm-contracts'
// =============================================================
// Pi AI Service - 统一 LLM 接口（编排层）
// 已接入 @earendil-works/pi-ai，零改动复用 30+ Provider
//
// 实现已按职责拆分到 ./pi-ai/ 子目录（纯重构,行为零变化）:
//   - pi-ai/providers.ts       provider 常量表(OAUTH_PROVIDERS 等) + listProviders/oauthLogin
//   - pi-ai/model-utils.ts     safeGetModels/resolveModel + 静态/自定义模型 ModelInfo 映射
//   - pi-ai/model-fetch.ts     在线模型获取(失败 TTL 缓存 + in-flight 去重)
//   - pi-ai/provider-models.ts fetchProviderModels(静态+keyless+在线+自定义 合并去重)
//   - pi-ai/custom-models.ts   自定义模型 CRUD(settings.models.customModels)
//   - pi-ai/connection-test.ts testConnection(最小请求验证 API Key)
// 本文件保留 PiAIService 类骨架: 公共方法签名不变,委托子模块组合。
// =============================================================

import { getEnvApiKey } from '@earendil-works/pi-ai/compat'
import type { ModelInfo, ProviderInfo, StreamEvent, TestConnectionResult } from '@shared/types'
import { errText } from '../utils/err-text'
import { compactPlainChat } from './compaction-helper'
import { dshRouteFingerprint } from './dsh/provider-patch'
import { dshRouteFor } from './dsh/route'
import { dshReasoningEffort } from './dsh/route-names'
import { createDshRuntime, type DshRuntime, dshPinnedKey } from './dsh/runtime'
import { TtlLruCache } from './eaa-cache'
import { keystoreService } from './keystore-service'
import { testProviderConnection } from './pi-ai/connection-test'
import {
  addCustomModelEntry,
  type CustomModelInput,
  type CustomModelUpdates,
  removeCustomModelEntry,
  updateCustomModelEntry,
} from './pi-ai/custom-models'
import { OnlineModelsFetcher } from './pi-ai/model-fetch'
import { resolveModel } from './pi-ai/model-utils'
import { fetchProviderModels } from './pi-ai/provider-models'
import { listProviders, oauthLogin } from './pi-ai/providers'
import { settingsService } from './settings-service'

// re-export 子模块公共 API(原定义于本文件,便于外部/测试直接导入)
export { OAUTH_KEY_URLS, OAUTH_PROVIDERS, PROVIDER_NAMES } from './pi-ai/providers'

class PiAIService {
  /**
   * R136 优化: listModels 结果缓存 (TTL 30s, 容量 32 providers)
   * Models 页展开/刷新、Chat/Agent 运行时的模型解析都调用 listModels,
   * 缓存避免反复重建 (静态 + 自定义 + 在线) 合并列表。
   * API Key / 自定义模型变更时主动失效。
   */
  private modelsCache = new TtlLruCache<ModelInfo[]>({ ttlMs: 30_000, maxEntries: 32 })
  /** 在线模型获取器(失败 TTL 缓存 + in-flight 去重状态见 pi-ai/model-fetch.ts) */
  private onlineFetcher = new OnlineModelsFetcher()
  /**
   * dsh 后端。SDK 的路由(provider/model)在 initialize 时进程级定死，
   * 因此按首个请求的 provider/model 懒建；换路由需重启或等 dsh 提供切换方法。
   */
  private dshRunner: DshRuntime | null = null

  // ===========================================================
  // Provider 管理
  // ===========================================================

  /** 列出所有已注册的 Provider（标记黑名单而非过滤）— 委托 pi-ai/providers.ts */
  async listProviders(): Promise<ProviderInfo[]> {
    return listProviders()
  }

  /** 列出指定 Provider 的所有模型（综合静态 + 自定义 + 在线获取） */
  async listModels(providerId: string): Promise<ModelInfo[]> {
    // R136 优化: TTL 缓存,避免每次都重建合并列表
    const cached = this.modelsCache.get(providerId)
    if (cached) return cached
    const result = await this.listAllKnownModels(providerId)
    this.modelsCache.set(providerId, result)
    return result
  }

  /**
   * 从 API 在线获取模型列表 — 合并逻辑见 pi-ai/provider-models.ts
   * (静态 + keyless 本地 + 在线 + 自定义,去重)
   */
  async fetchProviderModels(
    providerId: string,
    baseUrl?: string,
    apiKey?: string,
  ): Promise<ModelInfo[]> {
    return fetchProviderModels(providerId, this.onlineFetcher, baseUrl, apiKey)
  }

  /** 综合获取所有已知模型：静态 + 自定义 + 在线 */
  async listAllKnownModels(providerId: string): Promise<ModelInfo[]> {
    return this.fetchProviderModels(providerId)
  }

  /** 添加自定义模型到指定 Provider — CRUD 逻辑见 pi-ai/custom-models.ts */
  addCustomModel(providerId: string, model: CustomModelInput): ModelInfo {
    const result = addCustomModelEntry(providerId, model)
    // R136: 自定义模型变更,失效 listModels 缓存
    this.modelsCache.delete(providerId)
    return result
  }

  /** 从指定 Provider 移除自定义模型 */
  removeCustomModel(providerId: string, modelId: string): boolean {
    const removed = removeCustomModelEntry(providerId, modelId)
    if (removed) {
      // R136: 自定义模型变更,失效 listModels 缓存
      this.modelsCache.delete(providerId)
    }
    return removed
  }

  /** 更新自定义模型属性 */
  updateCustomModel(providerId: string, modelId: string, updates: CustomModelUpdates): boolean {
    const updated = updateCustomModelEntry(providerId, modelId, updates)
    if (updated) {
      // R136: 自定义模型变更,失效 listModels 缓存
      this.modelsCache.delete(providerId)
    }
    return updated
  }

  /** 按 id 去重模型列表 — 已委托到 ./pi-ai-helpers.ts dedupeModels */

  // ===========================================================
  // 连接测试 — 委托 pi-ai/connection-test.ts testProviderConnection
  // ===========================================================

  /** 测试 Provider 连接（发送一个最小请求验证 API Key） */
  async testConnection(
    providerId: string,
    apiKey: string,
    _baseUrl?: string,
  ): Promise<TestConnectionResult> {
    return testProviderConnection(providerId, apiKey, _baseUrl)
  }

  // ===========================================================
  // 流式对话 — dsh 后端
  // ===========================================================

  /**
   * 流式对话 - 返回异步迭代器，供 IPC handler 逐事件转发到渲染进程
   */
  async *chatStream(params: {
    providerId: string
    modelId: string
    messages: Array<{ role: string; content: string }>
    systemPrompt?: string
    thinking?: ModelThinkingLevel
    maxTokens?: number
  }): AsyncGenerator<StreamEvent> {
    const model = resolveModel(params.providerId, params.modelId)
    let messages = params.messages
    if (model) {
      try {
        const compaction = settingsService.getSettings().chat?.compaction
        messages = await compactPlainChat(params.messages, model, {
          enabled: compaction?.enabled ?? true,
          reserveTokens: compaction?.reserveTokens ?? 8000,
          keepRecentTokens: compaction?.keepRecentTokens ?? 16000,
        })
      } catch (err) {
        console.warn('[PiAI] chat compaction skipped:', errText(err))
      }
    }
    yield* this.resolveStreamRunner(params).chatStream({ ...params, messages })
  }

  /**
   * 流式后端（仅 dsh）。
   * chatStream 参数与 AsyncGenerator<StreamEvent> 返回与 pi 路径一致，可互换。
   */
  private resolveStreamRunner(params: {
    providerId: string
    modelId: string
    maxTokens?: number
    thinking?: ModelThinkingLevel
  }): DshRuntime {
    const route = dshRouteFor(params.providerId, params.modelId)
    const model = resolveModel(params.providerId, params.modelId)
    const reasoningEffort = dshReasoningEffort(model?.thinkingLevelMap, params.thinking, {
      reasoning: model?.reasoning,
    })
    const maxTokens = resolveChatMaxTokens(params.maxTokens, model?.maxTokens)
    const configFingerprint = dshRouteFingerprint(params.providerId)
    const key = dshPinnedKey({
      provider: route.providerId,
      model: route.modelId,
      maxTokens,
      reasoningEffort,
      configFingerprint,
    })
    const spawn = () =>
      createDshRuntime({
        provider: route.providerId,
        model: route.modelId,
        ...(maxTokens === undefined ? {} : { maxTokens }),
        reasoningEffort,
        configFingerprint,
      })
    if (!this.dshRunner) {
      this.dshRunner = spawn()
    } else if (this.dshRunner.routeKey !== key) {
      const retiring = this.dshRunner
      this.dshRunner = spawn()
      void retiring.disposeWhenIdle().catch((err: unknown) => {
        console.warn('[PiAI] dsh runtime retire failed:', err)
      })
    }
    return this.dshRunner
  }

  // ===========================================================
  // API Key 管理
  // ===========================================================

  setApiKey(providerId: string, apiKey: string) {
    keystoreService.setApiKey(providerId, apiKey)
    // OPT-1: API key 变更后清除失败缓存,允许重新尝试在线模型获取
    this.onlineFetcher.clearFailure(providerId)
    // R136: API key 变更可能影响在线模型列表,失效缓存
    this.modelsCache.delete(providerId)
  }

  deleteApiKey(providerId: string) {
    keystoreService.deleteApiKey(providerId)
    // OPT-1: API key 删除后清除失败缓存
    this.onlineFetcher.clearFailure(providerId)
    // R136: API key 删除后在线模型列表会变化,失效缓存
    this.modelsCache.delete(providerId)
  }

  getApiKey(providerId: string): string | undefined {
    return keystoreService.getApiKey(providerId) ?? getEnvApiKey(providerId)
  }

  // ===========================================================
  // 内部工具方法 — safeGetModels/resolveModel 已下沉到 pi-ai/model-utils.ts
  // ===========================================================

  // ===========================================================
  // OAuth 登录（PKCE/device-code 流程）— 委托 pi-ai/providers.ts oauthLogin
  // ===========================================================

  async oauthLogin(providerId: string): Promise<{
    success: boolean
    error?: string
    authUrl?: string
    pollInterval?: number
  }> {
    return oauthLogin(providerId)
  }

  // ===========================================================
  // 以下纯函数已迁移到 ./pi-ai-helpers.ts:
  //   - dedupeModels: 按 id 去重模型列表
  //   - selectCheapestModel / selectProbeModel: 连接测试选探测模型(跳过套餐专属 SKU)
  //   - mapEvent: pi-ai AssistantMessageEvent → 前端 StreamEvent
  //   - extractPartialToolCall: 从 partial AssistantMessage 提取 toolCall
  //   - isRetryableError: 判定错误是否可重试(网络/限流/5xx)
  // 这些函数无 I/O、无单例状态,可被 Vitest 直接单元测试。
  // ===========================================================

  // ===========================================================
  // 对话压缩在 chatStream 里调用 compactPlainChat（见文件顶部 import）
  // ===========================================================
}

export const piAIService = new PiAIService()

/**
 * 教师对话没单独传上限时，用设置页的 chat.maxTokens。
 * 不能低于模型目录自己的 maxTokens：默认 4096 曾把长输出模型截断。
 * 调用方传了数字就照用（例如成绩录入要压短）。
 */
function resolveChatMaxTokens(
  explicit: number | undefined,
  modelMax: number | undefined,
): number | undefined {
  if (typeof explicit === 'number' && explicit > 0) return explicit
  let fromSettings: number | undefined
  try {
    const value = settingsService.getSettings().chat?.maxTokens
    if (typeof value === 'number' && value > 0) fromSettings = value
  } catch {
    // 设置读失败时不另造上限，dsh 用自己的默认
  }
  const floors = [modelMax, fromSettings].filter((n): n is number => typeof n === 'number' && n > 0)
  if (!floors.length) return undefined
  return Math.max(...floors)
}
