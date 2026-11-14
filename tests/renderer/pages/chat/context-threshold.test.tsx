// =============================================================
// 压缩阈值口径 — UI 必须与主进程 computeAdaptiveReserve 一致
// 主进程: max(4096, min(reserveTokens, floor(ctx*0.1)))
// 旧 UI: max(4096, floor(ctx*0.1)) — 忽略用户 reserveTokens,
// ctx=900K/reserve=8000 时 UI 画 90% 阈值线,实际 99.1% 才压缩。
// =============================================================

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeAdaptiveReserve } from '../../../../src/shared/compaction'

vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (_k: string, fb?: string) => fb ?? _k }),
}))

import { ContextStatusBar } from '../../../../src/renderer/pages/Chat/components/ContextStatusBar'

afterEach(() => cleanup())

describe('computeAdaptiveReserve — 共享公式', () => {
  it('用户 reserve 小于 10% 时取用户值(下限 4096)', () => {
    expect(computeAdaptiveReserve(8000, 900000)).toBe(8000)
  })
  it('用户 reserve 大于 10% 时封顶 10%', () => {
    expect(computeAdaptiveReserve(200000, 900000)).toBe(90000)
  })
  it('小窗口下限 4096', () => {
    expect(computeAdaptiveReserve(1000, 32000)).toBe(4096)
  })
})

describe('ContextStatusBar — 阈值线用用户 reserve', () => {
  it('reserve=8000/ctx=900000 时阈值线在 99.1% 而非 90%', () => {
    const { container } = render(
      <ContextStatusBar
        modelContext={900000}
        modelMaxOutput={4096}
        reserveTokens={8000}
        lastUsage={null}
        lastCost={0}
        lastModel=""
      />,
    )
    // 阈值线 left = (ctx-reserve)/ctx*100 = 99.111%
    const marker = container.querySelector('[data-testid="compaction-threshold"]') as HTMLElement
    expect(marker).not.toBeNull()
    // (900000-8000)/900000*100 ≈ 99.11,而非旧实现的 90
    expect(parseFloat(marker.style.left)).toBeCloseTo(99.111, 2)
  })
})