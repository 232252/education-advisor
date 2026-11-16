// =============================================================
// 学业时间口径 — 学期标识与今日日期(主进程/渲染端共用)
// 学期: 9 月–次年 2 月为第 1 学期, 3–8 月为第 2 学期。
// 日期一律本地时区: UTC 口径在东八区凌晨会把"今天"算成昨天。
// =============================================================

/** 当前学期标识,如 "2025-2026-1" */
export function currentSemester(now: Date = new Date()): string {
  const year = now.getFullYear()
  const month = now.getMonth() + 1
  const semester = month >= 9 || month <= 2 ? 1 : 2
  const startYear = month >= 9 ? year : year - 1
  return `${startYear}-${startYear + 1}-${semester}`
}

/** 本地时区今日 YYYY-MM-DD */
export function todayIsoDate(now: Date = new Date()): string {
  const pad = (x: number) => String(x).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/**
 * batch84: 严格真实日期校验 — 格式 YYYY-MM-DD 且历法上真实存在。
 * '2026-13-99'/'昨天'/'2026-5-1'/'2026-02-30' 均拒绝;闰年 2028-02-29 合法。
 * 考试日期落盘后渲染端按字符串排序/筛选,非法值会静默错乱,须入口拒绝。
 */
export function isRealIsoDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1) return false
  // 用本地时区构造并回读三段,历法不存在的日期(2/30、平年 2/29)会进位失真
  const d = new Date(year, month - 1, day)
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day
}
