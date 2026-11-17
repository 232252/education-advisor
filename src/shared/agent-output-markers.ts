// =============================================================
// agent-output-markers — 「部分输出 + 错误」拼接标记(单一来源)
//
// agent 执行失败但已有流式输出时,AgentExecution.output 不是纯错误文本,
// 而是「模型正文 + 错误尾注」。尾注标记此前以字面量散落在:
//   产生点 main/services/agent/execution.ts(3 处: 中断/LLM错误/catch)
//   消费点 renderer/stores/chat/agent-bridge-slice.ts(据 [中断] 去重)
//          main/services/cron/execution.ts(失败分类取错误信号)
// 任一处改动都会让另两处静默失配 → 这里收口为常量 + 提取函数。
// =============================================================

/** 流式输出中途被打断(abort/部分输出): `${正文}\n\n[中断] ${error}` */
export const MARKER_INTERRUPTED = '[中断]'

/** 无输出即失败(LLM 侧错误): `[LLM 错误] ${error}` */
export const MARKER_LLM_ERROR = '[LLM 错误]'

/** catch 路径的部分输出 + 异常: `${正文}\n[error] ${error}` */
export const MARKER_CATCH_ERROR = '[error]'

/** 全部错误尾注标记(按提取优先级排列) */
export const ERROR_MARKERS: readonly string[] = [
  MARKER_INTERRUPTED,
  MARKER_LLM_ERROR,
  MARKER_CATCH_ERROR,
]

/** 渲染层去重用的标记(P1-5: 已附 [中断] 标注则不二次追加错误文本) */
export function hasInterruptMarker(text: string | undefined | null): boolean {
  return !!text && text.includes(MARKER_INTERRUPTED)
}

/**
 * 从 output 中取出错误尾注;无标记返回 null。
 * 取「最后一个」标记之后的内容: 正文本身可能含方括号文本,
 * 而尾注恒定拼在末尾。
 *
 * 用途: cron 熔断等失败分类不得扫全文 —— 模型正文里的
 * 「429 / quota / 配额 / 用量上限」子串(周报写"本月 API 配额使用率"、
 * 订单号 1429、金额 4290)会被误判为配额失败而触发熔断。
 */
export function extractErrorTail(output: string | undefined | null): string | null {
  if (!output) return null
  let best = -1
  for (const marker of ERROR_MARKERS) {
    const idx = output.lastIndexOf(marker)
    if (idx > best) best = idx
  }
  if (best < 0) return null
  // 标记后须有实质错误内容;仅裸标记(如 `[中断]   `)视为无错误尾注,
  // 返回 null 而非裸标记 —— 否则退化判定会拿空标记去匹配配额词。
  const marker = ERROR_MARKERS.find((m) => output.lastIndexOf(m) === best) ?? ''
  const afterMarker = output.slice(best + marker.length).trim()
  if (afterMarker.length === 0) return null
  return output.slice(best).trim()
}
