// =============================================================
// grading/llm-message — AssistantMessage 抽取的公共件(纯函数)
//
// 背景:grading-pipeline 与 extreme-pipeline 各有一份逐字相同的
// extractResult(文本拼接 + usage 归一);rubric-extract 里还有一份
// 注释自认"与 grading-pipeline.extractResult 同逻辑的精简版"。
// 复制件的问题是:usage 口径(缺省 0 归一 / cacheRead 0 → undefined)
// 改一处漏两处,成本统计就会在不同策略下对不上。
//
// 本模块是唯一来源;需要整段文本用 extractAssistantText,
// 需要成本/用量用 extractAssistantResult。
// =============================================================

import type { AssistantMessage } from '@main/services/llm-contracts'

/** 批改链路使用的 usage 归一形态(缺省字段留 undefined,不虚报 0) */
export interface AssistantUsageSummary {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
}

/** 抽取助手消息的全部文本块(按模型输出顺序以换行拼接) */
export function extractAssistantText(message: AssistantMessage): string {
  return (message.content ?? [])
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
}

/**
 * 抽取助手消息文本 + 归一 usage。
 * usage 缺失时返回 undefined(调用方据此跳过成本累计,不按 0 计);
 * cacheRead/cacheWrite 为 0 时同样归 undefined(与 prompt cache 未命中区分)。
 */
export function extractAssistantResult(message: AssistantMessage): {
  text: string
  usage?: AssistantUsageSummary
} {
  const u = message.usage
  return {
    text: extractAssistantText(message),
    usage: u
      ? {
          input: u.input,
          output: u.output,
          cacheRead: u.cacheRead || undefined,
          cacheWrite: u.cacheWrite || undefined,
        }
      : undefined,
  }
}
