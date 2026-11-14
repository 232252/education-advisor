// =============================================================
// printStamp — 本地时区 YYYY-MM-DD 行为锚
// 收口复用 shared/academic-time.todayIsoDate 后输出必须不变。
// =============================================================

import { describe, expect, it } from 'vitest'
import { printStamp } from '../../src/renderer/components/print/primitives'

describe('printStamp', () => {
  it('输出本地时区 YYYY-MM-DD(补零)', () => {
    expect(printStamp(new Date(2026, 0, 5))).toBe('2026-01-05')
    expect(printStamp(new Date(2026, 10, 14))).toBe('2026-11-14')
    expect(printStamp(new Date(2026, 11, 31))).toBe('2026-12-31')
  })

  it('与 todayIsoDate 同口径(本地时区,非 UTC 截取)', () => {
    // 东八区凌晨: UTC 口径会把"今天"算成昨天,本地口径必须按本地日期
    const d = new Date(2026, 5, 1, 0, 30)
    expect(printStamp(d)).toBe('2026-06-01')
  })
})
