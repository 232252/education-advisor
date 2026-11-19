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
  // batch124: 只认末行以标记开头的尾注 — 原全文 includes,模型正文合法
  // 提及"[中断]"(向教师解释标记用法)时真实 LLM 错误提示被去重吞掉。
  // 尾注恒定拼在输出末尾(extractErrorTail 同口径);行首锚定排除行中引用。
  if (!text) return false
  const lines = text.split(/\r?\n/)
  // batch132: 末行是其他错误标记时向前回退 — '[中断] 429\n[error] xxx'
  // 叠加尾注是真实形态(extractErrorTail batch113 同口径),原只看末行
  // 返回 false,消费点去重失效错误文本被二次追加。
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = (lines[i] ?? '').trim()
    if (line.length === 0) continue
    if (line.startsWith(MARKER_INTERRUPTED)) return true
    if (ERROR_MARKERS.some((m) => line.startsWith(m))) continue
    return false
  }
  return false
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
  // batch113: 收集全部标记出现位置,从后向前取首个「有实质内容」的尾注 —
  // 原只取最后一个标记,catch 追加的裸 [error] 会吞掉前面真实的
  // [中断] 429 尾注,配额熔断分类失灵。
  const hits: Array<{ idx: number; marker: string }> = []
  for (const marker of ERROR_MARKERS) {
    let from = 0
    for (;;) {
      const idx = output.indexOf(marker, from)
      if (idx < 0) break
      // batch126: 行首锚定 — 标记须位于行首(容忍缩进),正文行中合法引用
      // (周报解释日志格式"[error] 429 quota")不算尾注,否则 cron 退化路径
      // 误判配额失败连续熔断停摆(hasInterruptMarker batch124 同口径)。
      const lineStart = output.lastIndexOf('\n', idx - 1) + 1
      if (output.slice(lineStart, idx).trim().length === 0) {
        hits.push({ idx, marker })
      }
      from = idx + marker.length
    }
  }
  hits.sort((a, b) => b.idx - a.idx)
  for (const { idx, marker } of hits) {
    // 标记后须有实质错误内容;仅裸标记(如 `[中断]   `)视为无错误尾注,
    // 继续向前回退 —— 否则退化判定会拿空标记去匹配配额词。
    // batch113: 后续出现的其他标记不算实质内容 — '[中断] 429\n[error]'
    // 回退到 [中断] 时,尾部的裸 [error] 须剥掉,只留真实错误文本。
    const rest = output.slice(idx + marker.length)
    let nextIdx = rest.length
    for (const m of ERROR_MARKERS) {
      // batch127: 行首锚定同检测路径 — 尾注内行中引用其他标记
      // ('[中断] 详见 [error] 日志 429')不得截断,否则 429 丢失熔断分类失灵。
      let from = 0
      for (;;) {
        const p = rest.indexOf(m, from)
        if (p < 0) break
        const lineStart = rest.lastIndexOf('\n', p - 1) + 1
        if (rest.slice(lineStart, p).trim().length === 0) {
          if (p < nextIdx) nextIdx = p
          break
        }
        from = p + m.length
      }
    }
    const content = rest.slice(0, nextIdx).trim()
    if (content.length === 0) continue
    return `${marker} ${content}`
  }
  return null
}
