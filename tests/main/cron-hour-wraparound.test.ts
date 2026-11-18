// batch 116 — 小时步进跨午夜回绕(batch115 只修了分钟侧)
// resolveBitableSyncExpression(1440)→0 */23 * * *,实际触发 0 点/23 点,
// 回绕间隔仅 1 小时,同步频率远超教师设定。修复: 收敛 24 因子。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { resolveBitableSyncExpression } = await import(
  '../../src/main/services/cron/schedule-validation'
)

/** 计算小时步进表达式相邻触发间隔(含跨日回绕)的最小值(小时) */
function minHourGap(expr: string): number {
  // batch120: 无安全因子时落每日(24h),属不降频兜底
  if (/^0 0 \* \* \*$/.test(expr)) return 24
  const m = expr.match(/^0 \*\/(\d+) \* \* \*$/)
  if (!m) return Number.NaN
  const step = Number(m[1])
  const fires: number[] = []
  for (let h = 0; h < 24; h += step) fires.push(h)
  let min = Number.POSITIVE_INFINITY
  for (let i = 1; i < fires.length; i++) min = Math.min(min, fires[i] - fires[i - 1])
  // 跨日回绕: 末次 → 次日首次
  min = Math.min(min, 24 - fires[fires.length - 1] + fires[0])
  return min
}

describe('resolveBitableSyncExpression — 小时回绕', () => {
  it('1440 分钟(24h)不得产出 */23(缺陷形态: 回绕间隔 1 小时)', () => {
    const expr = resolveBitableSyncExpression(1440)
    expect(expr).not.toBe('0 */23 * * *')
    expect(minHourGap(expr)).toBeGreaterThanOrEqual(12)
  })

  it('1200 分钟(20h)回绕间隔不得小于 12 小时', () => {
    const expr = resolveBitableSyncExpression(1200)
    expect(minHourGap(expr)).toBeGreaterThanOrEqual(12)
  })

  it('420 分钟(7h)收敛到安全因子', () => {
    const expr = resolveBitableSyncExpression(420)
    expect(minHourGap(expr)).toBeGreaterThanOrEqual(6)
  })

  it('24 因子照常(回归锚)', () => {
    expect(resolveBitableSyncExpression(360)).toBe('0 */6 * * *')
    expect(resolveBitableSyncExpression(720)).toBe('0 */12 * * *')
  })
})