// batch 132 — isTooAggressiveCron 前导零全范围绕过成本护栏
// '00-59' 精确比较失配,单项无 / 不进展开分支 → 放行;
// validateCronExpression(parseInt) 与 node-cron 均接受前导零 → 每分钟跑。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { isTooAggressiveCron } = await import('../../src/main/services/cron/schedule-validation')

describe('isTooAggressiveCron — 前导零', () => {
  it('00-59 判激进(缺陷形态: 精确比较失配放行)', () => {
    expect(isTooAggressiveCron('00-59 * * * *')).toBe(true)
  })

  it('00-59/1 步进同样拦截', () => {
    expect(isTooAggressiveCron('00-59/1 * * * *')).toBe(true)
  })

  it('0-59/01 前导零步进同样拦截', () => {
    expect(isTooAggressiveCron('0-59/01 * * * *')).toBe(true)
  })

  it('00,01,02 密集列表同样拦截', () => {
    expect(isTooAggressiveCron('00,01,02 * * * *')).toBe(true)
  })

  it('标准 0-59 行为不变(回归锚)', () => {
    expect(isTooAggressiveCron('0-59 * * * *')).toBe(true)
    expect(isTooAggressiveCron('*/5 * * * *')).toBe(false)
    expect(isTooAggressiveCron('0,30 * * * *')).toBe(false)
  })

  it('稀疏前导零列表不误伤(回归锚)', () => {
    expect(isTooAggressiveCron('00,15,30,45 * * * *')).toBe(false)
  })
})