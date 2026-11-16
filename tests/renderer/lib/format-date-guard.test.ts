// =============================================================
// batch 75 — formatDate 须防非法时间戳(与 formatDateTime/formatBytes 同口径)
// 缺陷: formatDate 无 Number.isFinite/isNaN(getTime()) 守卫,
// formatDate(NaN)/超界 epoch/Invalid Date 输出 "NaN-NaN-NaN" 脏文本,
// 渗入考试日期/打印 stamp 等消费点。同文件 formatDateTime/formatBytes
// 均已加守卫返回占位符,formatDate 是唯一漏网。契约: 非法输入返回 '—'。
// =============================================================

import { describe, expect, it } from 'vitest'
import { formatDate } from '../../../src/renderer/lib/ui-utils'

describe('formatDate — 非法输入守卫', () => {
  it('NaN 时间戳返回占位符', () => {
    expect(formatDate(Number.NaN)).toBe('—')
  })

  it('Infinity 时间戳返回占位符', () => {
    expect(formatDate(Number.POSITIVE_INFINITY)).toBe('—')
    expect(formatDate(Number.NEGATIVE_INFINITY)).toBe('—')
  })

  it('超界 epoch(超出 Date 可表示范围)返回占位符', () => {
    expect(formatDate(8.64e15 + 1)).toBe('—')
    expect(formatDate(-8.64e15 - 1)).toBe('—')
  })

  it('Invalid Date 对象返回占位符', () => {
    expect(formatDate(new Date('not-a-date'))).toBe('—')
  })

  it('合法时间戳正常格式化(回归锚)', () => {
    // 2026-01-15 本地时区
    const d = new Date(2026, 0, 15)
    expect(formatDate(d)).toBe('2026-01-15')
    expect(formatDate(d.getTime())).toBe('2026-01-15')
  })

  it('epoch 0 正常格式化(回归锚)', () => {
    const d = new Date(0)
    const pad = (x: number) => String(x).padStart(2, '0')
    expect(formatDate(0)).toBe(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
  })
})