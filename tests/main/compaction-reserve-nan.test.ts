// batch 116 — computeAdaptiveReserve 对非有限窗口无防呆
// contextWindow=NaN/undefined(目录模型缺字段)时 Math.floor(NaN) 穿透返回 NaN,
// threshold 比较恒 false → 自动压缩静默失效每轮超窗。渲染端有 modelContext>0
// 守卫主进程没有。修复: 非有限/≤0 窗口回退固定 reserve。

import { describe, expect, it } from 'vitest'
import { computeAdaptiveReserve } from '../../src/shared/compaction'

describe('computeAdaptiveReserve — 非有限窗口防呆', () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -100])(
    '窗口=%s 返回有限正数(缺陷形态: NaN 穿透)',
    (bad) => {
      const r = computeAdaptiveReserve(4096, bad)
      expect(Number.isFinite(r)).toBe(true)
      expect(r).toBeGreaterThan(0)
    },
  )

  it('reserveTokens 非有限同样防呆', () => {
    const r = computeAdaptiveReserve(Number.NaN, 32000)
    expect(Number.isFinite(r)).toBe(true)
    expect(r).toBeGreaterThan(0)
  })

  it('正常窗口行为不变(回归锚)', () => {
    expect(computeAdaptiveReserve(8000, 900000)).toBe(8000)
    expect(computeAdaptiveReserve(1000, 32000)).toBe(4096)
    expect(computeAdaptiveReserve(4096, 4096)).toBe(2048)
  })
})