// batch 119 — 护栏逗号列表跨小时回绕间隔漏判
// batch115 只给单项 */N 补了回绕检查,多项列表展开后仅查相邻间隔:
// '0,56' 相邻差 56≥5 放行,实际 56→次小时 0 仅 4 分钟。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { isTooAggressiveCron } = await import('../../src/main/services/cron/schedule-validation')

describe('isTooAggressiveCron — 列表回绕', () => {
  it('0,56 回绕间隔 4 分钟判激进(缺陷形态: 放行)', () => {
    expect(isTooAggressiveCron('0,56 * * * *')).toBe(true)
  })

  it('2,58 回绕间隔 4 分钟判激进', () => {
    expect(isTooAggressiveCron('2,58 * * * *')).toBe(true)
  })

  it('0,30 回绕安全放行(回归锚)', () => {
    expect(isTooAggressiveCron('0,30 * * * *')).toBe(false)
  })

  it('0,15,30,45 稀疏放行(回归锚)', () => {
    expect(isTooAggressiveCron('0,15,30,45 * * * *')).toBe(false)
  })

  it('密集列表相邻间隔判定不变(回归锚)', () => {
    expect(isTooAggressiveCron('10,11 * * * *')).toBe(true)
  })
})