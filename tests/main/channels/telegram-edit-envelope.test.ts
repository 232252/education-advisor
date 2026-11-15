// batch 51 — Telegram createReplySession edit 静默失败
// editMessageText 失败(限流/网络)不查信封 → finalize 假成功,
// 用户永远看到占位消息,最终答案丢失且无错误上报。
// 契约: 编辑失败必须抛错(与 push 的信封校验同口径)。

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const mocks = vi.hoisted(() => ({
  jsonFetch: vi.fn(),
}))

vi.mock('../../../src/main/services/channels/adapters/_shared/bot-http', () => ({
  jsonFetch: mocks.jsonFetch,
  outboundText: (c: { text: string }) => c.text,
  proxyHint: () => '',
}))

import { createTelegramAdapter } from '../../../src/main/services/channels/adapters/telegram/index'

const msg = {
  channel: 'telegram',
  providerMessageId: '1',
  chat: { id: '123', type: 'p2p' },
  sender: { id: 'u1', name: '家长' },
  text: '问题',
  attachments: [],
  receivedAt: Date.now(),
  raw: {},
} as never

describe('Telegram createReplySession — 编辑信封', () => {
  it('editMessageText 业务失败时 finalize 抛错而非假成功', async () => {
    mocks.jsonFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('sendMessage')) {
        return { ok: true, status: 200, json: { ok: true, result: { message_id: 7 } }, text: '' }
      }
      // editMessageText: HTTP 200 但业务 ok:false(限流)
      return { ok: true, status: 200, json: { ok: false, description: 'Too Many Requests' }, text: '' }
    })
    const adapter = createTelegramAdapter()
    ;(adapter as unknown as { token: string }).token = 'test-token'
    const session = await adapter.createReplySession(msg, '思考中...')
    await expect(session.finalize('最终答案')).rejects.toThrow(/Too Many Requests/)
  })

  it('编辑成功时 finalize 正常收尾', async () => {
    mocks.jsonFetch.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: { ok: true, result: { message_id: 7 } },
      text: '',
    }))
    const adapter = createTelegramAdapter()
    ;(adapter as unknown as { token: string }).token = 'test-token'
    const session = await adapter.createReplySession(msg, '思考中...')
    await expect(session.finalize('最终答案')).resolves.toBeUndefined()
  })
})