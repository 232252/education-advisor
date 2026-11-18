// =============================================================
// 班级学生纯计算 — 风险排序 / 名单过滤 / 日期格式化
// =============================================================

import type { EAARiskLevel, EAAStudent } from '@shared/types'

/** 风险等级排序权重（极高 → 低） */
export const RISK_ORDER: Record<EAARiskLevel, number> = { 极高: 0, 高: 1, 中: 2, 低: 3 }

/** 本班学生（按 class_id 过滤 + 按风险等级排序）
 *  batch101: 排除软删除 — store 存未过滤全量,Students/Academics/Dashboard
 *  等消费方均滤 Deleted,此处漏网致已删学生仍现班级名单。 */
export function filterClassStudents(allStudents: EAAStudent[], classId: string): EAAStudent[] {
  return allStudents
    .filter((s) => s.class_id === classId && s.status !== 'Deleted')
    .sort((a, b) => RISK_ORDER[a.risk] - RISK_ORDER[b.risk])
}

/** 可分入的学生：未分班 + 其他班（不含本班），按姓名排序
 *  batch101: 排除软删除 — 已删学生不得被分入班级。 */
export function filterAssignableStudents(allStudents: EAAStudent[], classId: string): EAAStudent[] {
  return allStudents
    .filter((s) => s.class_id !== classId && s.status !== 'Deleted')
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** 创建日期格式化为 YYYY-MM-DD(共享实现=R2-21 收敛,避免四处漂移) */
export { formatDate } from '../../../lib/ui-utils'
