// batch 123 — resolveBitableSyncExpression 缺字段数闸(R151 同型)
// node-cron.validate 对 7+ 字段误返 true;isTooAggressiveCron 只处理
// 5/6 字段,'0 */1 * * * * *'(7字段)判安全原样注册。
// shared validateCronExpression 已卡 5/6 字段但此路径未用。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { resolveBitableSyncExpression } = await import(
  '../../src/main/services/cron/schedule-validation'
)

describe('resolveBitableSyncExpression — 结构闸', () => {
  it('7 字段表达式回退默认(缺陷形态: 原样注册)', () => {
    const expr = resolveBitableSyncExpression('0 */1 * * * * *')
    expect(expr).not.toBe('0 */1 * * * * *')
    expect(expr.trim().split(/\s+/).length).toBeLessThanOrEqual(6)
  })

  it('倒序区间表达式回退默认(batch113 同口径)', () => {
    const expr = resolveBitableSyncExpression('50-10 * * * *')
    expect(expr).not.toBe('50-10 * * * *')
  })

  it('合法 5 字段稀疏表达式原样保留(回归锚)', () => {
    expect(resolveBitableSyncExpression('0 */6 * * *')).toBe('0 */6 * * *')
  })

  it('合法 6 字段固定秒原样保留(回归锚)', () => {
    expect(resolveBitableSyncExpression('30 */5 * * * *')).toBe('30 */5 * * * *')
  })
})