// batch 130 — resolveBitableSyncExpression >24h 设定反而降频到每日
// hours>12 一律 '0 0 * * *':设 2880 分钟(48h)→每日触发,比设定频繁 2 倍,
// 违反 batch120 锁定的"兜底不得比设定更频繁"。修复: 落每 N 日。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { resolveBitableSyncExpression } = await import(
  '../../src/main/services/cron/schedule-validation'
)

/** 每 N 日表达式的最小触发间隔(天);每日=1 */
function minDayGap(expr: string): number {
  if (/^0 0 \* \* \*$/.test(expr)) return 1
  const m = expr.match(/^0 0 \*\/(\d+) \* \*$/)
  if (m) return Number(m[1])
  return Number.NaN
}

describe('resolveBitableSyncExpression — 超 24h 不降频', () => {
  it('2880 分钟(48h)实际间隔 ≥2 天(缺陷形态: 每日)', () => {
    const expr = resolveBitableSyncExpression(2880)
    expect(minDayGap(expr)).toBeGreaterThanOrEqual(2)
  })

  it('4320 分钟(72h)实际间隔 ≥3 天', () => {
    const expr = resolveBitableSyncExpression(4320)
    expect(minDayGap(expr)).toBeGreaterThanOrEqual(3)
  })

  it('1440 分钟(24h)仍每日(回归锚)', () => {
    expect(resolveBitableSyncExpression(1440)).toBe('0 0 * * *')
  })

  it('小时分支照常(回归锚)', () => {
    expect(resolveBitableSyncExpression(360)).toBe('0 */6 * * *')
    expect(resolveBitableSyncExpression(1380)).toBe('0 0 * * *')
  })
})