// =============================================================
// batch 90 — formatDateTime 须防越界 epoch(与 formatDate 同口径)
// 缺陷: formatDateTime 只有 Number.isFinite 守卫,缺 isNaN(getTime())。
// 有限但超出 Date 可表示范围的 epoch(如 8.64e15+1)new Date() → Invalid,
// 输出 "NaN-NaN-NaN NaN:NaN:NaN" 脏文本。来源: cron 任务 lastRunAt
// (可被手改/旧备份恢复)、频道 connectedAt、报告 mtimeMs。
// batch75 已修同文件 formatDate,formatDateTime 是漏网(契约应一致返回 '—')。
// =============================================================

import { describe, expect, it } from 'vitest'
import { formatDateTime } from '../../../src/renderer/lib/ui-utils'

describe('formatDateTime — 非法/越界输入守卫', () => {
  it('NaN 返回占位符', () => {
    expect(formatDateTime(Number.NaN)).toBe('—')
  })

  it('Infinity 返回占位符', () => {
    expect(formatDateTime(Number.POSITIVE_INFINITY)).toBe('—')
    expect(formatDateTime(Number.NEGATIVE_INFINITY)).toBe('—')
  })

  it('超界 epoch(有限但 Date 不可表示)返回占位符', () => {
    // 8.64e15 是 Date 上界,超出后 new Date() → Invalid Date
    expect(formatDateTime(8.64e15 + 1)).toBe('—')
    expect(formatDateTime(-8.64e15 - 1)).toBe('—')
  })

  it('极大有限值(1e18)返回占位符而非脏文本', () => {
    const out = formatDateTime(1e18)
    expect(out).toBe('—')
    expect(out).not.toContain('NaN')
  })

  it('合法时间戳正常格式化(回归锚)', () => {
    const d = new Date(2026, 0, 15, 8, 30, 45)
    expect(formatDateTime(d.getTime())).toBe('2026-01-15 08:30:45')
  })

  it('epoch 0 正常格式化(回归锚)', () => {
    const d = new Date(0)
    const pad = (x: number) => String(x).padStart(2, '0')
    expect(formatDateTime(0)).toBe(
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
    )
  })
})
