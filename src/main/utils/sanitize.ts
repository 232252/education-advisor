// =============================================================
// 统一参数 sanitize 纯函数（唯一权威实现）
// 以 ipc/eaa-sanitize.ts 为基准合并,消除 4 份漂移副本:
//   - ipc/eaa-sanitize.ts        → re-export 本模块
//   - ipc/class/params.ts        → re-export 本模块
//   - services/eaa/tools/sanitize.ts 的 tokenizeQuery → re-export 本模块
// 这些是安全关键代码:防止命令注入 / 路径遍历 / 控制字符注入
// 安全关键:不要修改字符集逻辑,任何改动都需要安全审查。
// =============================================================

import path from 'node:path'

/**
 * 剥离不可见 Unicode 字符(零宽空格、BOM、软连字符等)并 trim。
 * M17a 收敛: 此前 sanitizeName/sanitizeFreeText(本模块)、privacy/params.ts sanitize、
 * profile-handlers.ts sanitizeName 三处手写同一段正则——清洗规则升级(如新增不可见字符)
 * 要改四处。现以此为唯一权威实现,各 sanitize 变体复用;
 * 变体间的字符集**差异**(控制字符/元字符/路径分隔符策略)仍留在各自函数中。
 */
export function stripInvisibleUnicode(input: string): string {
  // batch81: 补 U+00AD 软连字符 — 注释明言剥软连字符但原区间遗漏,
  // 含软连字符姓名绕过清洗致隐私脱敏名单失配/成绩文件分裂。
  return input
    .replace(/[\u00AD\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF\uFFF9-\uFFFB]/g, '')
    .trim()
}

/**
 * 参数 sanitize:允许字母、数字、中文、常见姓名符号('()·.)、下划线、连字符。
 * 剥离不可见 Unicode 字符,拒绝 NUL 和以 -- 开头的输入(防止参数注入)。
 *
 * 安全关键:不要修改字符集逻辑,任何改动都需要安全审查。
 */
export function sanitizeName(name: unknown, field: string): string {
  if (typeof name !== 'string') {
    throw new Error(`${field} must be a string`)
  }
  // 剥离不可见 Unicode 字符(零宽空格、BOM 等)
  const cleaned = stripInvisibleUnicode(name)
  if (cleaned.length === 0) {
    throw new Error(`${field} cannot be empty`)
  }
  if (cleaned.length > 64) {
    throw new Error(`${field} too long (max 64 chars)`)
  }
  // 拒绝控制字符(包括 NUL、换行符 \n \r、制表符等,防止参数注入和数据损坏)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control-char guard against injection
  if (/[\x00-\x1F\x7F]/.test(cleaned)) {
    throw new Error(`${field} contains control characters`)
  }
  // P5 修复:拒绝路径分隔符和路径遍历序列(与 profile-handlers 保持一致)
  // studentName 虽然作为 CLI 参数传递而非文件路径,但 entity_id 不应含 / \
  // 且 ../ 可能被下游服务拼接成文件路径(如 logs/<name>.json)
  if (/[/\\]/.test(cleaned)) {
    throw new Error(`${field} contains path separators`)
  }
  if (cleaned.includes('..')) {
    throw new Error(`${field} contains path traversal sequence (..)`)
  }
  if (/[`$;|&<>{}\\]/.test(cleaned)) {
    throw new Error(`${field} contains illegal characters`)
  }
  // 拒绝以 -- 开头的输入(防止参数注入)
  if (cleaned.startsWith('--')) {
    throw new Error(`${field} cannot start with --`)
  }
  return cleaned
}

/**
 * 自由文本 sanitize:用于 note / reason 等描述性字段。
 *
 * 与 sanitizeName 的差异:
 *   - 允许路径分隔符 / \ (note 常含 "迟到/早退" 等正常文本)
 *   - 允许 .. 序列 (note 常含 "继续努力..." 等省略号)
 *   - 允许 . () · 等常见标点
 *   - 仍拒绝控制字符(数据损坏防护)
 *   - 仍拒绝 -- 前缀(参数注入防护)
 *   - 仍拒绝 shell 元字符(防御纵深,eaaBridge 用 cross-spawn 非 shell,
 *     但保持与 eaa-tools.ts sanitizeArg 一致的拦截策略)
 *
 * 安全分析:note 作为 --note <value> 的 VALUE 传递给 cross-spawn,
 * 不经过 shell 解析,所以 / ; & 等元字符在 VALUE 位置不构成命令注入。
 * 但 -- 前缀仍需拒绝(防止被 CLI 解析器误认为 flag)。
 */
export function sanitizeFreeText(value: unknown, field: string, maxLength = 500): string {
  if (typeof value !== 'string') {
    throw new Error(`${field} must be a string`)
  }
  // 剥离不可见 Unicode 字符(零宽空格、BOM 等)
  const cleaned = stripInvisibleUnicode(value)
  if (cleaned.length === 0) {
    throw new Error(`${field} cannot be empty`)
  }
  if (cleaned.length > maxLength) {
    throw new Error(`${field} too long (max ${maxLength} chars)`)
  }
  // 拒绝控制字符(包括 NUL、换行符 \n \r、制表符等,防止数据损坏)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control-char guard against injection
  if (/[\x00-\x1F\x7F]/.test(cleaned)) {
    throw new Error(`${field} contains control characters`)
  }
  // 拒绝 shell 元字符(防御纵深,与 eaa-tools.ts sanitizeArg 一致)
  // 注意:与 sanitizeName 的差异 — 这里允许 ( ) 和 \,因为 note/reason 常含
  //   - "小明(三年级)" 等括号注释
  //   - "迟到\早退" 等路径分隔符(在 VALUE 位置不构成命令注入,cross-spawn 非 shell)
  // 安全分析:note 作为 --note <value> 的 VALUE 传递,cross-spawn 不经 shell 解析,
  // 所以 () \ 在 VALUE 位置不构成命令注入。仍拒绝 ; & | ` $ < > 等真正的 shell 元字符。
  if (/[&|;`$<>{}*?[\]#~!]/.test(cleaned)) {
    throw new Error(`${field} contains illegal characters`)
  }
  // 拒绝以 -- 开头的输入(防止参数注入:被 CLI 解析器误认为 flag)
  if (cleaned.startsWith('--')) {
    throw new Error(`${field} cannot start with --`)
  }
  return cleaned
}

/**
 * classId sanitize:只允许字母数字、连字符、点(用于班级编号如 "G7-3")
 */
export function sanitizeClassId(classId: unknown): string {
  if (typeof classId !== 'string') {
    throw new Error('classId must be a string')
  }
  const trimmed = classId.trim()
  if (trimmed.length === 0) {
    throw new Error('classId cannot be empty')
  }
  if (trimmed.length > 32) {
    throw new Error('classId too long (max 32 chars)')
  }
  if (!/^[A-Za-z0-9.-]+$/.test(trimmed)) {
    throw new Error('classId must be alphanumeric, dot or hyphen only')
  }
  // batch130: 与 sanitizeName/FreeText 安全契约对齐 — 纯点/.. 序列有路径
  // 语义,-- 开头被 CLI 解析器误认 flag(参数注入防线),classId 独漏。
  if (trimmed.includes('..') || /^\.+$/.test(trimmed)) {
    throw new Error('classId must not contain dot sequences')
  }
  if (trimmed.startsWith('--')) {
    throw new Error('classId cannot start with --')
  }
  return trimmed
}

/**
 * 简单 shell-style tokenizer:支持双引号包裹含空格的复合参数。
 * 使用 /\s/(任何空白符)作为分隔符,比旧版 ' '(仅空格)更健壮,
 * 能拦截 tab/换行注入。不支持转义引号(够用即可,避免与 Rust 端行为不一致)。
 *
 * 行为差异:含 tab/换行的查询会被分割(旧版 ' ' 分隔不会)。Agent LLM 输入几乎无 tab,风险极低。
 */
export function tokenizeQuery(query: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inQuote = false
  for (let i = 0; i < query.length; i++) {
    const ch = query[i]
    if (ch === '"') {
      inQuote = !inQuote
      continue
    }
    if (!inQuote && /\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

// =============================================================
// 路径参数安全守卫 — NUL 字节 / `..` 遍历 / 扩展名白名单
// 此前该三连检查在 eaa/params、excel-import、masking-handlers、
// sys-handlers 各有一份手写副本,语义微差、文案漂移。
// 返回 null = 通过;返回文案 = 直接作为该参数的结构化错误。
// =============================================================

export interface PathSafetyOptions {
  /** 错误文案中的参数名(如 outputFile/filePath/destPath) */
  field: string
  /** 扩展名白名单(小写、含点);省略则不校验扩展名 */
  allowedExts?: string[]
  /** 无扩展名时放行(导出场景 CLI 会补默认扩展名);默认必须命中白名单 */
  extOptional?: boolean
  /** true = 仅拒绝 `..` 独立路径段(dialog 选出的规范化绝对路径场景,允许 a..b.txt 文件名);
   *  false(默认) = 拒绝任意 `..` 子串(更严,拼接 CLI 参数的场景) */
  segmentTraversal?: boolean
}

export function validatePathSafety(p: string, opts: PathSafetyOptions): string | null {
  if (p.includes('\0')) {
    return `${opts.field} contains null bytes`
  }
  const traversed = opts.segmentTraversal ? p.split(/[\\/]/).includes('..') : p.includes('..')
  if (traversed) {
    return `${opts.field} contains path traversal (..)`
  }
  if (opts.allowedExts) {
    const ext = path.extname(p).toLowerCase()
    if (ext || !opts.extOptional) {
      if (!opts.allowedExts.includes(ext)) {
        return `${opts.field} extension not supported: ${ext}, allowed: ${opts.allowedExts.join(', ')}`
      }
    }
  }
  return null
}
