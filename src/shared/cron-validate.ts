// =============================================================
// Cron 表达式校验 — 双端单一来源(batch91)
// 此前渲染端 cron-utils 支持宏但硬拒 6 字段;主进程
// task-persistence 收 5/6 字段但拒宏 — node-cron 实测两者都接受,
// 双端契约漂移导致表单放行提交被拒/前端拦截后端却支持。
// 本模块为唯一结构校验实现:宏 + 5/6 字段(6 字段首段为秒),
// 每段范围/步长/列表严格校验(不吞 parseInt 尾部垃圾)。
// 主进程另有 node-cron.validate 交叉闸(R151: 7+ 字段误接受须先卡字段数)。
// =============================================================

export interface CronFieldRange {
  name: string
  min: number
  max: number
}

/** 5 字段: 分 时 日 月 周(0 和 7 都是周日) */
export const CRON_FIELD_RANGES: readonly CronFieldRange[] = [
  { name: '分钟', min: 0, max: 59 },
  { name: '小时', min: 0, max: 23 },
  { name: '日', min: 1, max: 31 },
  { name: '月', min: 1, max: 12 },
  { name: '周', min: 0, max: 7 },
] as const

/** 6 字段首段为秒(node-cron 扩展格式) */
export const CRON_SECONDS_RANGE: CronFieldRange = { name: '秒', min: 0, max: 59 }

export const CRON_MACROS: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
}

function validateCronField(field: string, range: CronFieldRange): string | null {
  if (field === '*') return null
  const subFields = field.split(',')
  for (const sub of subFields) {
    if (sub === '') return `空字段 "${field}"`
    // */n — 步长必须纯数字(parseInt 会吞 '5x' 尾部垃圾,
    // 判合法而 node-cron 拒绝 → 设置静默回退默认)
    if (sub.startsWith('*/')) {
      const stepStr = sub.slice(2)
      if (!/^\d+$/.test(stepStr)) return `步长 "${sub}" 无效`
      if (Number.parseInt(stepStr, 10) < 1) return `步长 "${sub}" 无效`
      continue
    }
    // a-b 或 a-b/n
    const rangeMatch = sub.match(/^(\d+)-(\d+)(?:\/(\d+))?$/)
    if (rangeMatch) {
      const [, startStr, endStr, stepStr] = rangeMatch
      const start = Number.parseInt(startStr, 10)
      const end = Number.parseInt(endStr, 10)
      if (start < range.min || start > range.max)
        return `${start} 超出范围 ${range.min}-${range.max}`
      if (end < range.min || end > range.max) return `${end} 超出范围 ${range.min}-${range.max}`
      // batch113: 倒序区间(50-10)node-cron 展开为空集 → 任务创建"成功"
      // 却永不执行(静默停摆),必须拒绝。
      if (start > end) return `区间 "${sub}" 起点大于终点(倒序区间不会触发任何调度)`
      if (stepStr && Number.parseInt(stepStr, 10) < 1) return `步长 ${stepStr} 无效`
      continue
    }
    // 纯数字 — 整段必须是数字('3x' 拒)
    if (!/^\d+$/.test(sub)) return `"${sub}" 不是有效数字`
    const num = Number.parseInt(sub, 10)
    if (num < range.min || num > range.max) return `${num} 超出范围 ${range.min}-${range.max}`
  }
  return null
}

/**
 * 统一校验:合法返回 null,非法返回错误文案。
 * 支持宏(@daily 等,大小写不敏感)与 5/6 字段(6 字段首段为秒)。
 */
export function validateCronExpression(expression: unknown): string | null {
  if (typeof expression !== 'string' || expression.trim().length === 0) {
    return 'expression 必须是非空字符串(空表达式会让任务静默停摆)'
  }
  const trimmed = expression.trim()
  const macroKey = trimmed.toLowerCase()
  if (macroKey.startsWith('@')) {
    if (macroKey in CRON_MACROS) return null
    return `未知宏表达式: ${expression} (支持: @yearly/@monthly/@weekly/@daily/@hourly)`
  }
  const parts = trimmed.split(/\s+/)
  if (parts.length < 5 || parts.length > 6) {
    return `expression "${expression}" 字段数 ${parts.length} 非法,cron 表达式应为 5 或 6 字段(需要 5 段: 分 时 日 月 周,或 6 段带秒)`
  }
  const ranges = parts.length === 6 ? [CRON_SECONDS_RANGE, ...CRON_FIELD_RANGES] : CRON_FIELD_RANGES
  for (let i = 0; i < parts.length; i++) {
    const err = validateCronField(parts[i], ranges[i])
    if (err) return `${ranges[i].name}: ${err}`
  }
  return null
}
