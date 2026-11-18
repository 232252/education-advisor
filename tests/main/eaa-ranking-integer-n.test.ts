// =============================================================
// batch 108 — rankingTool n 非整数放行
// 报"必须是正整数"但只查 >0: n=2.5 通过 → String(2.5) 传 CLI、
// slice(0,2.5) 截 2 条,契约不符。契约: 非整数拒绝;正整数照常。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ execute: vi.fn() }))

vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.execute },
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/eaa-ranking-int-test' },
}))

const { rankingTool } = await import('../../src/main/services/eaa/tools/report-tools')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.execute.mockResolvedValue({
    success: true,
    data: { ranking: [{ name: '张三', score: 95, class_id: 'G7-1' }] },
  })
})

describe('eaa_ranking — n 整数守卫', () => {
  it.each([2.5, 0.5, 10.1])('n=%s 拒绝(缺陷形态: 只查 >0)', async (n) => {
    await expect(rankingTool.execute('tc', { n })).rejects.toThrow(/正整数/)
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('正整数照常(回归锚)', async () => {
    const r = await rankingTool.execute('tc', { n: 5 })
    expect(r).toBeTruthy()
    expect(mocks.execute).toHaveBeenCalled()
  })

  it('缺省 n 照常(回归锚)', async () => {
    const r = await rankingTool.execute('tc', {})
    expect(r).toBeTruthy()
  })
})
