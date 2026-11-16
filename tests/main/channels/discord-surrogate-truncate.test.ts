// =============================================================
// batch 82 — Discord 出站 2000 截断不得劈开代理对(功能丢失)
// push slice(0,2000) 在第 2000 单元恰为 emoji 高代理时留孤立高代理项,
// Discord API 400 整条发送失败(telegram 同类 batch78 已修,discord 漏网)。
// 契约: 截断点落高代理回退一格,保住完整码点。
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

import { DiscordChannelAdapter } from '../../../src/main/services/channels/adapters/discord/index'

describe('Discord push — 代理对安全截断', () => {
  it('截断点落 emoji 高代理时回退一格(不留孤立代理)', async () => {
    mocks.jsonFetch.mockResolvedValue({ ok: true, status: 200, json: { id: 'm1' }, text: '' })
    const adapter = new DiscordChannelAdapter() as unknown as {
      token: string
      push: (t: { chatId: string }, c: { text: string }) => Promise<{ messageId?: string }>
    }
    adapter.token = 'bot-token'
    // 1999 个 a + emoji(占 2 单元):第 2000 单元是高代理,第 2001 是低代理
    const text = `${'a'.repeat(1999)}😀`
    await adapter.push({ chatId: 'c1' }, { text })
    const body = JSON.parse(mocks.jsonFetch.mock.calls[0][1].body as string) as { content: string }
    const last = body.content.charCodeAt(body.content.length - 1)
    // 末尾不得是孤立高代理(0xD800-0xDBFF)
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false)
    // 回退后应为 1999 个 a(完整码点边界)
    expect(body.content).toBe('a'.repeat(1999))
  })

  it('不超 2000 的文本原样发送(回归锚)', async () => {
    mocks.jsonFetch.mockResolvedValue({ ok: true, status: 200, json: { id: 'm2' }, text: '' })
    const adapter = new DiscordChannelAdapter() as unknown as {
      token: string
      push: (t: { chatId: string }, c: { text: string }) => Promise<{ messageId?: string }>
    }
    adapter.token = 'bot-token'
    await adapter.push({ chatId: 'c1' }, { text: '你好 😀' })
    const body = JSON.parse(mocks.jsonFetch.mock.calls[0][1].body as string) as { content: string }
    expect(body.content).toBe('你好 😀')
  })
})