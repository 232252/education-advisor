// =============================================================
// grading/llm-json — 模型输出 JSON 的容错解析阶梯(纯函数)
//
// 背景:批改(grading-pipeline)、卷面量规识别(rubric-extract)、
// 量规扣分点细化(rubric-refine)三处此前各自复制了同一段 20 行阶梯:
//   剥 markdown 围栏 → JSON.parse → 截取首尾大括号重试(散文包裹)
//   → parseJsonWithRepair 修复(截断/尾逗号) → 仍失败抛错
// 任一处改动漏同步,同一段模型输出就会在不同功能下表现不一致
// (有的能救回、有的直接报错),而教师看到的是"AI 有时好用有时不好用"。
// 统一到此处后,容错阶梯只有一份,错误文案按调用方语义传入。
//
// 围栏剥离口径(batch144 修正 batch81 同型漏网):
// 原三处调用方用全局 `replace(/```(?:json)?/gi, '')` 剥围栏 —— 批改评语
// 谈代码/markdown 时字符串值里的 ``` 会被一起删掉,合法 JSON 被静默改坏,
// 症状是"同样的卷子偶尔解析失败/评语被吃掉一段"。改为**锚定剥离**:
// 只有整段被围栏包裹时才剥(与 utils/json-repair 的 stripAnchoredFence 同口径),
// 字符串内部的 ``` 原样保留。
//
// 注意:本模块只做"文本 → JSON 值",不做业务字段校验;
// 字段级守卫仍在各调用方(questions/items 结构、分数钳制等)。
// =============================================================

import { parseJsonWithRepair } from '../../utils/json-repair'

/**
 * 锚定剥掉整段首尾 markdown 围栏。
 * 仅当 trim 后整段形如 ` ```lang\n...\n``` ` 才剥;字符串值内部的 ``` 保留。
 * 未包裹围栏时原样返回 trim 结果(交给后续大括号候选切片处理散文包裹)。
 */
export function stripAnchoredCodeFence(text: string): string {
  const trimmed = text.trim()
  const m = /^```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(trimmed)
  if (!m) return trimmed
  const inner = m[1].trim()
  // 只有围栏内容本身是 JSON 起始符时才认这块围栏(防把"以代码块收尾的散文"剥空)
  return inner.startsWith('{') || inner.startsWith('[') ? inner : trimmed
}

/**
 * 取首个围栏代码块的内容;没有围栏时返回 trim 后的全文。
 * 与 stripAnchoredCodeFence 的差别:只取第一个块,适合"围栏内才是答案、
 * 围栏外是解释文字"的严格路径(如核验子代理输出)。
 */
export function extractFirstCodeFence(text: string): string {
  const trimmed = text.trim()
  const m = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/)
  return m ? m[1].trim() : trimmed
}

/**
 * JSON 解析候选串(按可信度排序):
 * 1. 锚定剥围栏后的全文 —— 模型只输出 JSON(或整段被围栏包裹)时直接命中;
 * 2. 首个 `{` 到最后一个 `}` 的片段 —— 模型在 JSON 前后加了说明文字时命中。
 * 无成对大括号时只返回全文(交给修复解析处理截断情况)。
 */
export function jsonCandidates(text: string): string[] {
  const stripped = stripAnchoredCodeFence(text)
  const braceStart = stripped.indexOf('{')
  const braceEnd = stripped.lastIndexOf('}')
  return braceStart >= 0 && braceEnd > braceStart
    ? [stripped, stripped.slice(braceStart, braceEnd + 1)]
    : [stripped]
}

/**
 * 容错解析模型输出的 JSON。
 *
 * 阶梯:JSON.parse(逐个候选) → parseJsonWithRepair(最后一个候选)。
 * 全部失败时抛 `「label」不是有效 JSON` —— 文案由调用方给出业务语义
 * (批改输出 / 识别输出 / 细化输出),直接面向教师/日志,不要改成通用文案。
 */
export function parseLlmJson(text: string, label: string): unknown {
  const candidates = jsonCandidates(text)
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate)
    } catch {
      // 继续尝试下一个候选
    }
  }
  // 最后手段: 修复解析(截断/尾逗号等);仍失败按无有效输出处理
  try {
    return parseJsonWithRepair(candidates[candidates.length - 1] ?? text)
  } catch {
    throw new Error(`${label}不是有效 JSON`)
  }
}
