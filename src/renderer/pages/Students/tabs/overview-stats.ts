// =============================================================
// 学生概览统计 — 加/扣分计数与分数趋势
// 与 EAA 核心同口径: 已撤销事件(is_valid=false / reverted_by 非空 /
// reason_code=REVERT)不计入,否则撤销后计数虚高、趋势线累加无效补偿。
// =============================================================

import type { EAAHistoryEvent } from '@shared/types'

export interface OverviewStats {
  bonusCount: number
  deductCount: number
  timeline: { dates: string[]; scores: number[] }
}

/** 事件是否计入统计(排除已撤销与 REVERT 补偿) */
function isCountedEvent(e: EAAHistoryEvent): boolean {
  // batch139: 元素守卫 — EAA CLI 外部 JSON 含 null/缺 timestamp 时
  // e.reverted TypeError 整页概览崩(home-school isValidEvent 同数据源同口径)。
  if (!e || typeof e !== 'object' || typeof e.timestamp !== 'string') return false
  return !e.reverted && e.reason_code !== 'REVERT'
}

/** 计算概览加/扣分计数与最近 20 条有效事件的累计趋势 */
export function computeOverviewStats(events: EAAHistoryEvent[]): OverviewStats {
  const counted = events.filter(isCountedEvent)
  const bonusCount = counted.filter((e) => e.score_delta > 0).length
  const deductCount = counted.filter((e) => e.score_delta < 0).length

  const dates: string[] = []
  const scores: number[] = []
  let cumulative = 0
  for (const evt of counted.slice(-20)) {
    // batch139: 非有限分跳过 — score_delta:null/NaN 原累加污染趋势线
    if (!Number.isFinite(evt.score_delta)) continue
    cumulative += evt.score_delta
    dates.push(new Date(evt.timestamp).toLocaleDateString([], { month: 'short', day: 'numeric' }))
    scores.push(cumulative)
  }
  return { bonusCount, deductCount, timeline: { dates, scores } }
}
