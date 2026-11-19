// batch 130 — estimateMessageTokens/serializeConversation 块级 null 崩溃
// content 数组内 null 块:b.type TypeError;R132 只过滤消息级 null,
// 块级漏网,异常穿透 chatStream 热路径。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { estimateMessageTokens, compactChatMessagesSimple } = await import(
  '../../src/main/services/compaction-helper'
)

describe('estimateMessageTokens — 块级空值', () => {
  it('content:[null] 不抛返回 0(缺陷形态: TypeError)', () => {
    expect(() => estimateMessageTokens({ role: 'user', content: [null] } as never)).not.toThrow()
    expect(estimateMessageTokens({ role: 'user', content: [null] } as never)).toBe(0)
  })

  it('混合 null 与合法块照常估算', () => {
    const tokens = estimateMessageTokens({
      role: 'user',
      content: [null, { type: 'text', text: '你好世界' }, undefined],
    } as never)
    expect(tokens).toBeGreaterThan(0)
  })

  it('字符串 content 行为不变(回归锚)', () => {
    expect(estimateMessageTokens({ role: 'user', content: '你好' } as never)).toBeGreaterThan(0)
  })
})

describe('compactChatMessagesSimple — 块级 null 不穿透', () => {
  it('含 null 块的消息参与压缩不抛(缺陷形态: 热路径崩溃)', () => {
    const msgs = [
      { role: 'user', content: [null, { type: 'text', text: '字'.repeat(300) }] },
      ...Array.from({ length: 10 }, (_, i) => ({
        role: i % 2 === 0 ? 'assistant' : 'user',
        content: '字'.repeat(700),
      })),
    ]
    expect(() => compactChatMessagesSimple(msgs as never, 8000, 4096, 500)).not.toThrow()
  })
})