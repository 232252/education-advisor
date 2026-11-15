// =============================================================
// feishu reply — 截断不得劈开 emoji 代理对
//
// 缺陷: text.slice(0, 4000) 按 UTF-16 截断,边界恰为 emoji 高代理时
// 产生 lone surrogate → JSON 转义成 \ud83d 之类,飞书拒收/乱码。
// 契约: 按码点截断,输出不含孤立代理项。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { sendReply } from '../../src/main/services/channels/adapters/feishu/reply'

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i++
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true
    }
  }
  return false
}

describe('sendReply — 代理对安全截断', () => {
  it('截断边界恰为 emoji 高代理时不产生孤立代理项', async () => {
    const replyMock = vi.fn().mockResolvedValue({ code: 0 })
    const client = { im: { message: { reply: replyMock } } }
    // 3999 个 ASCII + emoji(占 2 个 UTF-16 单元):slice(0,4000) 恰劈开 emoji
    const text = `${'a'.repeat(3999)}😀${'b'.repeat(100)}`
    await sendReply(client as never, 'om_1', text)
    expect(replyMock).toHaveBeenCalledTimes(1)
    const arg = replyMock.mock.calls[0][0] as { data: { content: string } }
    const parsed = JSON.parse(arg.data.content) as { text: string }
    expect(hasLoneSurrogate(parsed.text)).toBe(false)
    expect(parsed.text).toContain('截断')
    // 码点截断: 第 4000 个码点恰是完整 emoji → 整个保留(不劈开)
    expect(parsed.text.includes('😀')).toBe(true)
    expect(parsed.text.startsWith('a'.repeat(3999))).toBe(true)
  })

  it('短文本原样透传(含 emoji)', async () => {
    const replyMock = vi.fn().mockResolvedValue({ code: 0 })
    const client = { im: { message: { reply: replyMock } } }
    await sendReply(client as never, 'om_1', '你好😀')
    const arg = replyMock.mock.calls[0][0] as { data: { content: string } }
    expect(JSON.parse(arg.data.content)).toEqual({ text: '你好😀' })
  })

  it('长纯中文截断仍生效且不超限', async () => {
    const replyMock = vi.fn().mockResolvedValue({ code: 0 })
    const client = { im: { message: { reply: replyMock } } }
    await sendReply(client as never, 'om_1', '中'.repeat(5000))
    const arg = replyMock.mock.calls[0][0] as { data: { content: string } }
    const parsed = JSON.parse(arg.data.content) as { text: string }
    expect(parsed.text.length).toBeLessThanOrEqual(4020)
    expect(parsed.text).toContain('截断')
  })
})