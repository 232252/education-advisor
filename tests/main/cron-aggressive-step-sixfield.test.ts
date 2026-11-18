// batch 114 — 激进护栏两处漏网
// ①单项「范围+步进」0-30/1 每小时 0–30 分每分钟触发,两条判定路都不命中;
// ②6 字段(带秒)表达式恒取 fields[0] 当分钟,`0 * * * * *`(每秒)被读成
//   分钟='0' 判安全原样注册。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { isTooAggressiveCron, resolveBitableSyncExpression } = await import(
  '../../src/main/services/cron/schedule-validation'
)

describe('isTooAggressiveCron — 单项范围+步进', () => {
  it('0-30/1 判激进(缺陷形态: 放行每分钟跑)', () => {
    expect(isTooAggressiveCron('0-30/1 * * * *')).toBe(true)
  })

  it('10-40/2 判激进', () => {
    expect(isTooAggressiveCron('10-40/2 * * * *')).toBe(true)
  })

  it('0-30/15 稀疏放行(回归锚)', () => {
    expect(isTooAggressiveCron('0-30/15 * * * *')).toBe(false)
  })

  it('裸范围 0-30 / 5-59 放行口径保留(回归锚)', () => {
    expect(isTooAggressiveCron('0-30 * * * *')).toBe(false)
    expect(isTooAggressiveCron('5-59 * * * *')).toBe(false)
  })
})

describe('isTooAggressiveCron — 6 字段读对列', () => {
  it('0 * * * * *(每秒)判激进(缺陷形态: 读秒段当分钟判安全)', () => {
    expect(isTooAggressiveCron('0 * * * * *')).toBe(true)
  })

  it('*/2 * * * * *(每2秒)判激进', () => {
    expect(isTooAggressiveCron('*/2 * * * * *')).toBe(true)
  })

  it('0 0 * * * *(每小时整点)放行', () => {
    expect(isTooAggressiveCron('0 0 * * * *')).toBe(false)
  })

  it('30 */5 * * * *(每5分钟第30秒)放行', () => {
    expect(isTooAggressiveCron('30 */5 * * * *')).toBe(false)
  })
})

describe('resolveBitableSyncExpression — 6 字段激进回退', () => {
  it('每秒表达式不得原样返回(缺陷形态: 原样注册)', () => {
    expect(resolveBitableSyncExpression('0 * * * * *')).not.toBe('0 * * * * *')
  })

  it('合法 5 字段稀疏表达式原样保留(回归锚)', () => {
    expect(resolveBitableSyncExpression('0 */6 * * *')).toBe('0 */6 * * *')
  })
})