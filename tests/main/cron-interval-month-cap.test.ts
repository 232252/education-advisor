// batch 132 — resolveBitableSyncExpression 超 31 天步进产出非法/降频表达式
// days=ceil(hours/24) 无上限:100000 分钟(≈69天)→'0 0 */70 * *',日字段
// 步进 70 超值域 1-31 实际仅每月 1 日触发(≈30天)<设定;Infinity→
// '0 0 */Infinity * *' 被调度绑定静默拒绝同步永久停摆。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { resolveBitableSyncExpression } = await import(
  '../../src/main/services/cron/schedule-validation'
)
const { validateCronExpression } = await import('../../src/shared/cron-validate')

describe('resolveBitableSyncExpression — 超月与非法输入', () => {
  it('100000 分钟(≈69天)产物合法且日步进不超 31(缺陷形态: */70 非法)', () => {
    const expr = resolveBitableSyncExpression(100000)
    expect(validateCronExpression(expr)).toBeNull()
    const m = expr.match(/^0 0 \*\/(\d+) \* \*$/)
    if (m) expect(Number(m[1])).toBeLessThanOrEqual(31)
  })

  it('Infinity 输入产物合法(缺陷形态: */Infinity 静默停摆)', () => {
    const expr = resolveBitableSyncExpression(Number.POSITIVE_INFINITY)
    expect(validateCronExpression(expr)).toBeNull()
  })

  it('NaN 输入产物合法', () => {
    const expr = resolveBitableSyncExpression(Number.NaN)
    expect(validateCronExpression(expr)).toBeNull()
  })

  it('48h/72h 行为不变(回归锚)', () => {
    expect(resolveBitableSyncExpression(2880)).toBe('0 0 */2 * *')
    expect(resolveBitableSyncExpression(4320)).toBe('0 0 */3 * *')
  })

  it('正常分钟数照常(回归锚)', () => {
    expect(resolveBitableSyncExpression(360)).toBe('0 */6 * * *')
    expect(resolveBitableSyncExpression(1440)).toBe('0 0 * * *')
  })
})