/**
 * 本地 JSON 解析修复工具
 * 处理常见模型输出问题：截断 JSON、尾逗号、多余文本等
 */

/**
 * batch81: 锚定剥整段首尾 markdown 围栏 — 原全局 replace(/```(?:json)?/gi,'')
 * 会删改字符串值内的 ```(批改评语谈代码/markdown 极常见),合法 JSON 首候选
 * 即被静默删改后按成功返回。仅当围栏包裹整段(剥后以 { 或 [ 开头)才剥,
 * 字符串内部的 ``` 原样保留。
 */
function stripAnchoredFence(text: string): string {
  const t = text.trim()
  const m = /^```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(t)
  if (m) {
    const inner = m[1].trim()
    if (inner.startsWith('{') || inner.startsWith('[')) return inner
  }
  return t
}

function parseJsonWithRepair<T = unknown>(json: string): T {
  // 先尝试直接解析
  try {
    return JSON.parse(json) as T
  } catch {
    // 继续修复尝试
  }

  // batch81: 锚定剥整段首尾围栏(不全局删字符串内的 ```)
  let text = stripAnchoredFence(json)

  // 如果 JSON 被文本包裹，尝试提取 { 到 } 之间的内容
  const firstBrace = text.indexOf('{')
  const lastBrace = text.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const candidate = text.slice(firstBrace, lastBrace + 1)
    try {
      return JSON.parse(candidate) as T
    } catch {
      // 继续修复尝试
    }
  }

  // 修复尾逗号（对象/数组末尾的逗号）— 字符串感知:仅去结构尾逗号,
  // 字符串值内的 ," / ,] 序列原样保留(原全局正则会静默删改字符串内容)。
  text = stripStructuralTrailingCommas(text)

  // 尝试修复
  try {
    return JSON.parse(text) as T
  } catch {
    // 继续修复尝试
  }

  // 处理截断的字符串值（缺少闭合引号）：逐字符扫描，若最终停在字符串内部则补上闭合引号
  let insideString = false
  let escaped = false
  for (const ch of text) {
    if (escaped) {
      escaped = false
    } else if (ch === '\\') {
      escaped = true
    } else if (ch === '"') {
      insideString = !insideString
    }
  }
  if (insideString) {
    text = `${text}"`
  }

  // 最后尝试
  try {
    return JSON.parse(text) as T
  } catch (err) {
    throw new Error(`JSON 解析失败: ${(err as Error).message}`)
  }
}

export { parseJsonWithRepair }

/**
 * 字符串感知的结构尾逗号剥离:逐字符扫描跟踪字符串边界,仅当逗号
 * (跳过空白后)紧跟 } 或 ] 且不在字符串内时删除该逗号。字符串值内的
 * ," / ,] 序列原样保留(全局正则 /,\s*([}\]])/g 会误删字符串内容)。
 */
function stripStructuralTrailingCommas(text: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === ',') {
      let j = i + 1
      while (j < text.length && /\s/.test(text[j])) j++
      if (text[j] === '}' || text[j] === ']') {
        // 结构尾逗号:跳过逗号(保留其后空白与闭合符)
        continue
      }
    }
    out += ch
  }
  return out
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** 模型输出 → JSON 对象: 去围栏,先整体后大括号切片,再走修复 */
export function parseJsonObject(
  text: string,
  errorMessage = '输出不是 JSON 对象',
): Record<string, unknown> {
  // batch81: 锚定剥整段首尾围栏(不全局删字符串内的 ```)
  const stripped = stripAnchoredFence(text)
  const start = stripped.indexOf('{')
  const end = stripped.lastIndexOf('}')
  const candidates =
    start >= 0 && end > start ? [stripped, stripped.slice(start, end + 1)] : [stripped]
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (isPlainObject(parsed)) return parsed
    } catch {
      // 下一个候选
    }
  }
  try {
    const parsed: unknown = parseJsonWithRepair(candidates[candidates.length - 1] ?? stripped)
    if (isPlainObject(parsed)) return parsed
  } catch {
    // 归一为可分类的解析错误
  }
  throw new Error(errorMessage)
}
