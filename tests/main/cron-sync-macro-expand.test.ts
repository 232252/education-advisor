// batch 127 — 同步间隔宏被当分钟数,'@daily' 变每 6 小时
// 宏 split 后 1 段<5 走分钟分支,Number('@daily')||360→360→0 */6,
// 比设定频繁 4 倍(@weekly 28 倍/@monthly 120 倍),违反不降频契约。
// batch91 已把宏定为合法 cron,此解析器未跟进。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { resolveBitableSyncExpression } = await import(
  '../../src/main/services/cron/schedule-validation'
)

describe('resolveBitableSyncExpression — 宏展开', () => {
  it('@daily 展开为每日(缺陷形态: 每 6 小时)', () => {
    expect(resolveBitableSyncExpression('@daily')).toBe('0 0 * * *')
  })

  it('@hourly 展开为每小时', () => {
    expect(resolveBitableSyncExpression('@hourly')).toBe('0 * * * *')
  })

  it('@weekly 展开为每周(缺陷形态: 每 6 小时)', () => {
    expect(resolveBitableSyncExpression('@weekly')).toBe('0 0 * * 0')
  })

  it('@monthly 展开为每月', () => {
    expect(resolveBitableSyncExpression('@monthly')).toBe('0 0 1 * *')
  })

  it('完整 cron 表达式与分钟数行为不变(回归锚)', () => {
    expect(resolveBitableSyncExpression('0 */6 * * *')).toBe('0 */6 * * *')
    expect(resolveBitableSyncExpression(360)).toBe('0 */6 * * *')
    expect(resolveBitableSyncExpression(30)).toBe('*/30 * * * *')
  })
})