// batch 140 — estimateMessageTokens 非字符串 text 穿透 + evaluateCompaction 兜底环无守卫
// b.type==='text'&&b.text 放行 text:123 → for(const ch of text) TypeError;
// evaluateCompaction 的 sdkTokens 有 try/catch 但 charTokens 循环同一计算
// 无守卫,异常穿透 chatStream 热路径。batch130 只守 null 块,非字符串同族漏网。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { estimateMessageTokens, evaluateCompaction } = await import(
  '../../src/main/services/compaction-helper'
)

describe('estimateMessageTokens — 非字符串文本', () => {
  it('text:123 不抛(缺陷形态: for-of TypeError)', () => {
    const msg = { role: 'user', content: [{ type: 'text', text: 123 }] }
    expect(() => estimateMessageTokens(msg as never)).not.toThrow()
  })

  it('thinking:{} 同样不抛', () => {
    const msg = { role: 'assistant', content: [{ type: 'thinking', thinking: {} }] }
    expect(() => estimateMessageTokens(msg as never)).not.toThrow()
  })

  it('合法字符串照常估算(回归锚)', () => {
    const msg = { role: 'user', content: [{ type: 'text', text: '你好世界' }] }
    expect(estimateMessageTokens(msg as never)).toBeGreaterThan(0)
  })
})

describe('evaluateCompaction — 兜底环守卫', () => {
  it('非字符串文本块不穿透热路径(缺陷形态: charTokens 循环崩)', () => {
    const messages = [{ role: 'user', content: [{ type: 'text', text: 123 }] }]
    const model = { contextWindow: 8000 }
    const settings = { enabled: true, reserveTokens: 2000 }
    expect(() => evaluateCompaction(messages as never, model as never, settings as never)).not.toThrow()
  })
})