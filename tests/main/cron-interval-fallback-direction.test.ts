// batch 120 — 同步间隔因子收敛兜底反向降频承诺
// 分钟分支 45/50/55 无 ≥ 因子落 ?? 30,比用户设置更频繁;
// 小时分支 23h 下调 */12 同样更频繁。承诺是"不低于设定间隔"。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { resolveBitableSyncExpression } = await import(
  '../../src/main/services/cron/schedule-validation'
)

/** 分钟步进表达式的最小触发间隔(含跨小时回绕) */
function minMinuteGap(expr: string): number {
  const m = expr.match(/^\*\/(\d+) \* \* \* \*$/)
  if (m) {
    const step = Number(m[1])
    const fires: number[] = []
    for (let x = 0; x < 60; x += step) fires.push(x)
    let min = Number.POSITIVE_INFINITY
    for (let i = 1; i < fires.length; i++) min = Math.min(min, fires[i] - fires[i - 1])
    return Math.min(min, 60 - fires[fires.length - 1] + fires[0])
  }
  if (/^0 \* \* \* \*$/.test(expr)) return 60
  return Number.NaN
}

/** 小时步进表达式的最小触发间隔(含跨日回绕) */
function minHourGap(expr: string): number {
  const m = expr.match(/^0 \*\/(\d+) \* \* \*$/)
  if (m) {
    const step = Number(m[1])
    const fires: number[] = []
    for (let h = 0; h < 24; h += step) fires.push(h)
    let min = Number.POSITIVE_INFINITY
    for (let i = 1; i < fires.length; i++) min = Math.min(min, fires[i] - fires[i - 1])
    return Math.min(min, 24 - fires[fires.length - 1] + fires[0])
  }
  if (/^0 0 \* \* \*$/.test(expr)) return 24
  return Number.NaN
}

describe('resolveBitableSyncExpression — 兜底不得比设定更频繁', () => {
  it.each([45, 50, 55])('%i 分钟间隔实际最小间隔 ≥ 设定(缺陷形态: 落 30)', (m) => {
    const expr = resolveBitableSyncExpression(m)
    expect(minMinuteGap(expr)).toBeGreaterThanOrEqual(m)
  })

  it('1380 分钟(23h)实际最小间隔 ≥ 23h(缺陷形态: 落 */12)', () => {
    const expr = resolveBitableSyncExpression(1380)
    expect(minHourGap(expr)).toBeGreaterThanOrEqual(23)
  })

  it('有因子可用时行为不变(回归锚)', () => {
    expect(resolveBitableSyncExpression(19)).toBe('*/20 * * * *')
    expect(resolveBitableSyncExpression(30)).toBe('*/30 * * * *')
    expect(resolveBitableSyncExpression(360)).toBe('0 */6 * * *')
  })
})