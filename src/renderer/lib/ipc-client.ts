// =============================================================
// Host 客户端封装 — 桌面与浏览器共用同源 Web 数据面
// 域接口类型单一来源在 @shared/api(经 ./window-api 聚合)
// =============================================================

import { translateEaaError } from './eaa-error-messages'
import { envelopeFailureText, type IpcEnvelope } from './ipc-envelope'
import type { WindowAPI } from './window-api'

declare global {
  interface ImportMeta {
    readonly env: { readonly MODE: string }
  }
}

export type { WindowAPI } from './window-api'

let webApiOverride: WindowAPI | null = null

/** 安装唯一业务运行时：同源 Host Client。 */
export function setWebApiOverride(api: WindowAPI | null): void {
  webApiOverride = api
}

/** 获取 API 客户端（带安全检查） */
export function getAPI(): WindowAPI {
  if (webApiOverride) return webApiOverride
  // 仅测试环境允许注入 window.api 桩；生产构建只有 Host Client。
  if (import.meta.env.MODE === 'test' && window.api) return window.api
  throw new Error('Host API is not installed')
}

/**
 * 提取抛出的错误消息:Error 取 message,其余 String 化。
 * catch 块统一使用(与主进程 utils/err-text 同名同义)。
 */
export function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * 从 EAAResult 中提取最有用的错误信息。
 * 失败原因落在哪个字段上由 envelopeFailureText 统一决定(data → stderr → error → message)。
 *
 * D9 错误可观测性: 选取后经 EAA 错误翻译层处理 —
 * Rust AppError / bridge 层英文错误翻译为当前语言的用户可读提示,
 * 已是中文的消息与未知消息原样透传。
 */
export function getErrorMessage(
  result: Partial<IpcEnvelope<unknown>>,
  fallback = '未知错误',
): string {
  const raw = envelopeFailureText(result)
  if (!raw) return fallback
  return translateEaaError(raw) ?? raw
}
