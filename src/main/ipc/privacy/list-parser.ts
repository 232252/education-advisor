import type { PrivacyMapping } from '@shared/types'

const HEADER = '类型     化名           真名'
const SEPARATOR = '-'.repeat(40)
const TYPE_WIDTH = 6
const ALIAS_WIDTH = 12
const ALIAS_RE = /^.+_\d{3,}$/
const BUILTIN_TYPE_MAP = new Map<string, PrivacyMapping['entityType']>([
  ['S', 'person'],
  ['P', 'person'],
  ['C', 'org'],
  ['SCH', 'org'],
  ['ID', 'id_card'],
  ['ADDR', 'place'],
  ['PH', 'phone'],
])
const KNOWN_TYPES = new Set<PrivacyMapping['entityType']>([
  'person',
  'place',
  'org',
  'phone',
  'email',
  'id_card',
  'student_id',
  'custom',
])

function entityTypeFor(rawType: string): PrivacyMapping['entityType'] {
  return (
    BUILTIN_TYPE_MAP.get(rawType) ??
    (KNOWN_TYPES.has(rawType as PrivacyMapping['entityType'])
      ? (rawType as PrivacyMapping['entityType'])
      : 'custom')
  )
}

/** 解析 Rust CLI 的结构化 JSON 输出。 */
export function parsePrivacyListJson(data: unknown): PrivacyMapping[] {
  const rows =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as { mappings?: unknown }).mappings
      : undefined
  if (!Array.isArray(rows)) throw new Error('隐私映射列表 JSON 格式异常')
  return rows.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error('隐私映射列表 JSON 格式异常')
    }
    const { entityType, pseudonym, realName } = row as Record<string, unknown>
    if (
      typeof entityType !== 'string' ||
      !entityType.trim() ||
      typeof pseudonym !== 'string' ||
      !ALIAS_RE.test(pseudonym) ||
      !pseudonym.startsWith(`${entityType}_`) ||
      typeof realName !== 'string' ||
      !realName.trim()
    ) {
      throw new Error('隐私映射列表 JSON 格式异常')
    }
    return {
      entityType: entityTypeFor(entityType),
      pseudonym,
      realName: realName.trim(),
      createdAt: 0,
    }
  })
}

function parseTextRow(line: string): PrivacyMapping {
  const typeMatch = /^(\S+)(.*)$/.exec(line)
  if (!typeMatch) throw new Error('隐私映射列表输出格式异常')
  const rawType = typeMatch[1]
  const typeGap = Math.max(1, TYPE_WIDTH - Array.from(rawType).length + 1)
  let rest = typeMatch[2]
  if (!rest.startsWith(' '.repeat(typeGap))) throw new Error('隐私映射列表输出格式异常')
  rest = rest.slice(typeGap)

  const aliasMatch = /^(\S+)(.*)$/.exec(rest)
  if (!aliasMatch) throw new Error('隐私映射列表输出格式异常')
  const pseudonym = aliasMatch[1]
  const aliasGap = Math.max(1, ALIAS_WIDTH - Array.from(pseudonym).length + 1)
  rest = aliasMatch[2]
  if (!rest.startsWith(' '.repeat(aliasGap))) throw new Error('隐私映射列表输出格式异常')
  const realName = rest.slice(aliasGap).trim()
  if (!ALIAS_RE.test(pseudonym) || !pseudonym.startsWith(`${rawType}_`) || !realName) {
    throw new Error('隐私映射列表输出格式异常')
  }
  return { entityType: entityTypeFor(rawType), pseudonym, realName, createdAt: 0 }
}

/** 旧 EAA 二进制的文本表回退；新二进制应优先使用 JSON。 */
export function parsePrivacyListOutput(output: string): PrivacyMapping[] {
  const text = output.replace(/\r\n/g, '\n').trimEnd()
  if (text === '（无映射）') return []
  if (!text) throw new Error('隐私映射列表输出为空')

  const lines = text.split('\n')
  if (lines[0] !== HEADER || lines[1] !== SEPARATOR) {
    throw new Error('隐私映射列表输出格式异常')
  }
  const footer = lines.at(-1) ?? ''
  const countMatch = /^共 (\d+) 个$/.exec(footer)
  if (!countMatch) throw new Error('隐私映射列表输出格式异常')
  const declaredCount = Number(countMatch[1])
  if (!Number.isSafeInteger(declaredCount) || declaredCount === 0) {
    throw new Error('隐私映射列表输出格式异常')
  }
  if (lines.length !== declaredCount + 3) throw new Error('隐私映射列表输出格式异常')

  const mappings: PrivacyMapping[] = []
  for (const line of lines.slice(2, -1)) {
    mappings.push(parseTextRow(line))
  }

  if (mappings.length !== declaredCount) throw new Error('隐私映射列表输出格式异常')
  return mappings
}
