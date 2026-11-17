// =============================================================
// Cron 表达式校验 — 渲染端薄委托(batch91)
// 结构校验唯一来源: shared/cron-validate(与主进程同口径,
// 宏 + 5/6 字段;原渲染端硬拒 6 字段与主进程漂移)。
// 本模块只保留渲染端形态适配({valid,error})与 UI 预设。
// =============================================================

import { validateCronExpression } from '@shared/cron-validate'

export interface CronValidationResult {
  valid: boolean
  error?: string
}

/** 基本 cron 表达式校验 — 委托 shared 单一来源 */
export function validateCron(expr: string): CronValidationResult {
  const error = validateCronExpression(expr)
  return error === null ? { valid: true } : { valid: false, error }
}

/** Cron 预设快捷选项 */
export const CRON_PRESETS = [
  { label: '每小时', value: '0 * * * *' },
  { label: '每天 8:00', value: '0 8 * * *' },
  { label: '每周一 9:00', value: '0 9 * * 1' },
  { label: '每月 1 号', value: '0 0 1 * *' },
] as const
