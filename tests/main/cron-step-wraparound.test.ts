// batch 115 — */N 步进跨小时回绕绕过成本护栏
// */19 触发 0,19,38,57 分,57→次小时 0 分间隔仅 3 分钟,原护栏只判
// step<minMinutes 放行;resolveBitableSyncExpression(19) 还会主动产出 */19,
// "不低于5分钟"承诺自破。修复: 追加回绕间隔 60-floor(59/N)*N 判定。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { isTooAggressiveCron, resolveBitableSyncExpression } = await import(
  '../../src/main/services/cron/schedule-validation'
)

describe('isTooAggressiveCron — 步进回绕间隔', () => {
  it('*/19 回绕间隔 3 分钟判激进(缺陷形态: 放行)', () => {
    expect(isTooAggressiveCron('*/19 * * * *')).toBe(true)
  })

  it('*/7 回绕间隔 4 分钟判激进', () => {
    expect(isTooAggressiveCron('*/7 * * * *')).toBe(true)
  })

  it('*/8 回绕间隔 4 分钟判激进', () => {
    expect(isTooAggressiveCron('*/8 * * * *')).toBe(true)
  })

  it('60 的因子无回绕问题放行(回归锚)', () => {
    expect(isTooAggressiveCron('*/5 * * * *')).toBe(false)
    expect(isTooAggressiveCron('*/10 * * * *')).toBe(false)
    expect(isTooAggressiveCron('*/15 * * * *')).toBe(false)
    expect(isTooAggressiveCron('*/30 * * * *')).toBe(false)
  })

  it('*/6 回绕间隔 6 分钟放行', () => {
    expect(isTooAggressiveCron('*/6 * * * *')).toBe(false)
  })
})

describe('resolveBitableSyncExpression — 分钟数模式不产出回绕激进式', () => {
  it('19 分钟间隔不得产出 */19(缺陷形态: 自破不低于5分钟承诺)', () => {
    const expr = resolveBitableSyncExpression(19)
    expect(isTooAggressiveCron(expr)).toBe(false)
  })

  it('7 分钟间隔同样安全', () => {
    const expr = resolveBitableSyncExpression(7)
    expect(isTooAggressiveCron(expr)).toBe(false)
  })

  it('正常分钟数行为不变(回归锚)', () => {
    expect(resolveBitableSyncExpression(30)).toBe('*/30 * * * *')
    expect(resolveBitableSyncExpression(360)).toBe('0 */6 * * *')
  })
})