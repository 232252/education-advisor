// =============================================================
// batch 99 — compactChatMessagesSimple 兜底缺 keepRecent 上限
// compactAgentMessages 已把 keepRecent 钳到窗口 40%(小窗口模型上
// 用户填 16000 会让全部消息都算近期 → 压缩空转),但摘要失败走的
// 字符串截断兜底用裸 keepRecentTokens → splitIndex=0 原样返回,
// 超阈值不压缩,每轮 API 上下文超限。
// 契约: 8K 窗口 + keepRecent=16000 时兜底仍须缩减消息数。
// =============================================================

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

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

describe('compactChatMessagesSimple — keepRecent 窗口收敛', () => {
  it('小窗口+超大 keepRecent 仍压缩(缺陷形态: 原样返回)', () => {
    const input = msgs(16, 800) // 每条 ≈480 token,总 ≈7680 > 8000-1000=7000
    const out = compactChatMessagesSimple(input, 8000, 1000, 16000)
    expect(out.length).toBeLessThan(input.length)
    expect(out[0].role).toBe('user')
    expect(out[0].content).toContain('压缩')
  })

  it('正常窗口+正常 keepRecent 行为不变(回归锚)', () => {
    const input = msgs(12, 800)
    const out = compactChatMessagesSimple(input, 100000, 1000, 2000)
    // 总量低于阈值 → 原样
    expect(out.length).toBe(input.length)
  })

  it('超阈值+合理 keepRecent 照常压缩(回归锚)', () => {
    const input = msgs(12, 800)
    const out = compactChatMessagesSimple(input, 4000, 500, 1000)
    expect(out.length).toBeLessThan(input.length)
    expect(out.length).toBeGreaterThanOrEqual(2)
  })
})
