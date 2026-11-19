// batch 128 — 同步间隔宏大小写敏感,'@DAILY' 变每 6 小时
// batch127 宏展开查表大小写敏感;共享契约 cron-validate 明确宏大小写
// 不敏感(测试锁定 '@DAILY' 合法)。'@DAILY' 未展开走分钟分支→每 6 小时。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { resolveBitableSyncExpression } = await import(
  '../../src/main/services/cron/schedule-validation'
)

describe('resolveBitableSyncExpression — 宏大小写不敏感', () => {
  it('@DAILY 展开为每日(缺陷形态: 每 6 小时)', () => {
    expect(resolveBitableSyncExpression('@DAILY')).toBe('0 0 * * *')
  })

  it('@Weekly 混合大小写展开为每周', () => {
    expect(resolveBitableSyncExpression('@Weekly')).toBe('0 0 * * 0')
  })

  it('@HOURLY 展开为每小时', () => {
    expect(resolveBitableSyncExpression('@HOURLY')).toBe('0 * * * *')
  })

  it('小写宏行为不变(回归锚)', () => {
    expect(resolveBitableSyncExpression('@daily')).toBe('0 0 * * *')
    expect(resolveBitableSyncExpression('@monthly')).toBe('0 0 1 * *')
  })
})