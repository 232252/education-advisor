// =============================================================
// batch 78 — Telegram 出站截断不得劈开代理对(feishu/dingtalk 已修漏网)
// 缺陷: push/edit 用 text.slice(0,4096) 按 UTF-16 单元截断,第 4096
// 单元恰为 emoji 高代理时产生 lone surrogate,JSON 序列化后 Telegram
// 拒收(400)或乱码。契约: 截断回退到码点边界,无孤立代理项。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const mocks = vi.hoisted(() => ({ jsonFetch: vi.fn() }))
vi.mock('../../../src/main/services/channels/adapters/_shared/bot-http', () => ({
  jsonFetch: mocks.jsonFetch,
  outboundText: (c: { text: string }) => c.text,
  proxyHint: () => '',
}))

import { createTelegramAdapter } from '../../../src/main/services/channels/adapters/telegram/index'

/** 检查字符串无孤立代理项(每个高代理后须跟低代理,低代理前须有高代理) */
function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = s.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i++ // 跳过配对的低代理
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true // 无前导高代理的低代理
    }
  }
  return false
}

function lastPushedText(): string {
  const calls = mocks.jsonFetch.mock.calls
  const last = calls[calls.length - 1]
  const body = JSON.parse((last[1] as { body: string }).body) as { text: string }
  return body.text
}

describe('Telegram 出站 — 码点边界截断', () => {
  it('push: 4095 ASCII + emoji(第4096单元为高代理) → 无孤立代理', async () => {
    mocks.jsonFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: { ok: true, result: { message_id: 1 } },
      text: '',
    })
    const adapter = createTelegramAdapter()
    ;(adapter as unknown as { token: string }).token = 'test-token'
    // 4095 个 ASCII + 1 个 emoji(2 UTF-16 单元) → 总 4097 单元,截断点落在高代理
    const text = 'a'.repeat(4095) + '😀'
    await adapter.push({ chatId: '123' } as never, { kind: 'text', text } as never)
    const pushed = lastPushedText()
    expect(hasLoneSurrogate(pushed)).toBe(false)
    expect(pushed.length).toBeLessThanOrEqual(4096)
  })

  it('edit: 截断点落在 emoji 高代理 → 无孤立代理', async () => {
    mocks.jsonFetch.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: String(url).includes('sendMessage')
        ? { ok: true, result: { message_id: 7 } }
        : { ok: true },
      text: '',
    }))
    const adapter = createTelegramAdapter()
    ;(adapter as unknown as { token: string }).token = 'test-token'
    const msg = { chat: { id: '123' } } as never
    const session = await adapter.createReplySession(msg, '占位')
    const text = 'b'.repeat(4095) + '🎉'
    await session.finalize(text)
    // 最后一次调用是 editMessageText
    const pushed = lastPushedText()
    expect(hasLoneSurrogate(pushed)).toBe(false)
    expect(pushed.length).toBeLessThanOrEqual(4096)
  })

  it('短文本不截断(回归锚)', async () => {
    mocks.jsonFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: { ok: true, result: { message_id: 1 } },
      text: '',
    })
    const adapter = createTelegramAdapter()
    ;(adapter as unknown as { token: string }).token = 'test-token'
    await adapter.push({ chatId: '123' } as never, { kind: 'text', text: '你好😀' } as never)
    expect(lastPushedText()).toBe('你好😀')
  })
})