// batch 113 — 小窗口模型压缩预留钳制
// 缺陷: computeAdaptiveReserve 下限 4096 无窗口钳制,contextWindow=4096 时
// reserve=4096 → threshold=0;compactChatMessagesSimple 的 keepRecent 上限
// (窗口 40%)把全部消息算"近期" → splitIndex=0 原样返回,超窗不压缩每轮 API 超限。
// 修复: reserve 再钳 min(reserve, floor(window/2));simple 兜底保证至少压缩一条。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { computeAdaptiveReserve } from '../../src/shared/compaction'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { compactChatMessagesSimple } = await import('../../src/main/services/compaction-helper')

function msgs(n: number, chars: number) {
  return Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `第${i}条 `.padEnd(chars, '字'),
  }))
}

describe('computeAdaptiveReserve — 小窗口钳制', () => {
  it('4096 窗口 reserve 不超过窗口一半(缺陷形态: 4096 → threshold=0)', () => {
    expect(computeAdaptiveReserve(4096, 4096)).toBeLessThanOrEqual(2048)
  })

  it('2048 窗口 reserve 钳到 1024', () => {
    expect(computeAdaptiveReserve(4096, 2048)).toBe(1024)
  })

  it('正常窗口行为不变(回归锚)', () => {
    expect(computeAdaptiveReserve(8000, 900000)).toBe(8000)
    expect(computeAdaptiveReserve(200000, 900000)).toBe(90000)
    expect(computeAdaptiveReserve(1000, 32000)).toBe(4096)
  })
})

describe('compactChatMessagesSimple — 4096 小窗口仍压缩', () => {
  it('超窗+钳制后的 reserve 必须压缩(缺陷形态: 原样返回)', () => {
    const input = msgs(10, 400) // 每条 ≈240 token,总 ≈2400 > 4096-2048=2048
    const reserve = computeAdaptiveReserve(4096, 4096)
    const out = compactChatMessagesSimple(input, 4096, reserve, 2000)
    expect(out.length).toBeLessThan(input.length)
    expect(out[0].content).toContain('压缩')
  })

  it('单条超大消息也至少压缩一条(防 splitIndex=0 原样返回)', () => {
    const input = msgs(4, 1200)
    const out = compactChatMessagesSimple(input, 4096, 2048, 2000)
    expect(out.length).toBeLessThan(input.length)
  })

  it('低于阈值不压缩(回归锚)', () => {
    const input = msgs(3, 100)
    const out = compactChatMessagesSimple(input, 4096, 2048, 2000)
    expect(out.length).toBe(input.length)
  })
})