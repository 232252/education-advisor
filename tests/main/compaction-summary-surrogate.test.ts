// batch 125 — 压缩兜底摘要 slice(0,200) 劈 emoji 代理对
// 第 200 单元为高代理时产出孤立 surrogate 注入 LLM 上下文,
// JSON 转义后部分 provider 拒收/乱码。batch96 已修其他消费方,此处漏网。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { compactChatMessagesSimple } = await import('../../src/main/services/compaction-helper')

const hasLoneSurrogate = (s: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

describe('compactChatMessagesSimple — 摘要码点安全', () => {
  it('摘要截断边界恰为高代理时整对丢弃(缺陷形态: 孤立代理)', () => {
    // 首条消息第 200 单元(下标 199)是高代理: 199 个 a + emoji。
    // 总量须超 threshold(8000-4096=3904): 首条≈65 + 10×700汉字×0.6=4200
    const first = 'a'.repeat(199) + '😀'.repeat(30)
    const msgs = [
      { role: 'user', content: first },
      ...Array.from({ length: 10 }, (_, i) => ({
        role: i % 2 === 0 ? 'assistant' : 'user',
        content: '字'.repeat(700),
      })),
    ]
    const out = compactChatMessagesSimple(msgs, 8000, 4096, 500)
    expect(out.length).toBeLessThan(msgs.length)
    expect(out[0].content).toContain('压缩')
    expect(hasLoneSurrogate(out[0].content)).toBe(false)
  })

  it('BMP 摘要截断行为不变(回归锚)', () => {
    const msgs = [
      { role: 'user', content: '长'.repeat(300) },
      ...Array.from({ length: 10 }, (_, i) => ({
        role: i % 2 === 0 ? 'assistant' : 'user',
        content: '字'.repeat(700),
      })),
    ]
    const out = compactChatMessagesSimple(msgs, 8000, 4096, 500)
    expect(out[0].content).toContain('压缩')
    expect(hasLoneSurrogate(out[0].content)).toBe(false)
  })
})