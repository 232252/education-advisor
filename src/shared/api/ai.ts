// =============================================================
// IPC API 类型 — AI / LLM 域 (window.api.ai)
// 单一来源: preload 实现按此接口注解,契约由编译期强制
// =============================================================

import type { ModelInfo, ProviderInfo, StreamEvent, TestConnectionResult } from '@shared/types'

export interface AiAPI {
  /**
   * 成功是数组;失败(运行组件没准备好 / 模型目录读不出来)是失败信封。
   * 渲染层经 arrayOrThrow 解包——别把失败信封当数组用(2026-12-15)。
   */
  listProviders: () => Promise<ProviderInfo[] | { success: false; error?: string }>
  listModels: (providerId: string) => Promise<ModelInfo[]>
  getDshRoute: () => Promise<{ provider: string; model: string; reasoningEffort?: string } | null>
  selectDshRoute: (selection: {
    provider: string
    model: string
    reasoningEffort?: string
  }) => Promise<{ provider: string; model: string; reasoningEffort?: string }>
  testConnection: (
    providerId: string,
    apiKey: string,
    baseUrl?: string,
  ) => Promise<TestConnectionResult>
  setApiKey: (providerId: string, apiKey: string) => Promise<{ success: boolean }>
  deleteApiKey: (providerId: string) => Promise<{ success: boolean }>
  oauthLogin: (
    providerId: string,
  ) => Promise<{ success: boolean; error?: string; authUrl?: string }>
  chat: (params: {
    providerId: string
    modelId: string
    messages: Array<{ role: string; content: string }>
    systemPrompt?: string
    thinking?: string
    maxTokens?: number
  }) => Promise<{ success: boolean; message: string; sessionId?: string }>
  addCustomModel: (params: {
    providerId: string
    modelId: string
    name?: string
    contextWindow?: number
    maxOutputTokens?: number
    supportsReasoning?: boolean
    supportsImage?: boolean
    // 成功返回 ModelInfo;参数校验失败返回 {success:false,error}(处理器信封)
  }) => Promise<ModelInfo | { success: false; error?: string }>
  deleteCustomModel: (
    providerId: string,
    modelId: string,
  ) => Promise<{ success: boolean; error?: string }>
  updateCustomModel: (params: {
    providerId: string
    modelId: string
    name?: string
    contextWindow?: number
    maxOutputTokens?: number
    supportsReasoning?: boolean
    supportsImage?: boolean
    costPerInputToken?: number
    costPerOutputToken?: number
    api?: string
    baseUrl?: string
    // batch142: 主进程 handleIpc 失败信封带 error,类型补齐供前端透出原因
  }) => Promise<{ success: boolean; error?: string }>
  onStream: (callback: (event: StreamEvent) => void) => () => void
}
