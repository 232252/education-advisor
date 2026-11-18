// batch 125 — 同步间隔 61–89 分钟被 round 取整成每小时,违反不降频契约
// hours=Math.round(minutes/60):80→1→0 */1 * * *,实际 60 分钟<设定 80。
// batch120 已锁定"实际间隔≥设定",只测 45/50/55/1380,61–89 全段落网。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { resolveBitableSyncExpression } = await import(
  '../../src/main/services/cron/schedule-validation'
)

function minHourGap(expr: string): number {
  if (/^0 0 \* \* \*$/.test(expr)) return 24
  const m = expr.match(/^0 \*\/(\d+) \* \* \*$/)
  if (!m) return Number.NaN
  const step = Number(m[1])
  const fires: number[] = []
  for (let h = 0; h < 24; h += step) fires.push(h)
  let min = Number.POSITIVE_INFINITY
  for (let i = 1; i < fires.length; i++) min = Math.min(min, fires[i] - fires[i - 1])
  return Math.min(min, 24 - fires[fires.length - 1] + fires[0])
}

describe('resolveBitableSyncExpression — 61–89 分钟不降频', () => {
  it.each([61, 75, 80, 89])('%i 分钟实际最小间隔 ≥ 设定(缺陷形态: round 成 60)', (m) => {
    const expr = resolveBitableSyncExpression(m)
    expect(minHourGap(expr) * 60).toBeGreaterThanOrEqual(m)
  })

  it('整小时照常(回归锚)', () => {
    expect(resolveBitableSyncExpression(120)).toBe('0 */2 * * *')
    expect(resolveBitableSyncExpression(360)).toBe('0 */6 * * *')
  })
})