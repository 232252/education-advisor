// =============================================================
// dingtalk replyText — webhook 回 200+errcode≠0 不得当成功
//
// 缺陷: 仅查 resp.ok,sessionWebhook 过期/敏感词等回 200+errcode≠0
// 被当成功,回复静默丢失。契约: 解析 body errcode,非 0 抛错。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || '/tmp', isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))

import { DingtalkApiClient } from '../../src/main/services/channels/adapters/dingtalk/api'

function clientWithResponse(body: unknown, ok = true) {
  const fetchImpl = vi.fn(async () =>
    ({
      ok,
      status: ok ? 200 : 400,
      json: async () => body,
      text: async () => JSON.stringify(body),
    }) as Response,
  )
  return new DingtalkApiClient({ clientId: 'id', clientSecret: 'sec', fetchImpl })
}

describe('replyText — errcode 检查', () => {
  it('200 + errcode≠0(过期)抛错,不当成功', async () => {
    const client = clientWithResponse({ errcode: 310000, errmsg: 'session expired' })
    await expect(client.replyText('https://webhook', 'hi')).rejects.toThrow()
  })

  it('200 + errcode=0 正常成功', async () => {
    const client = clientWithResponse({ errcode: 0, errmsg: 'ok' })
    await expect(client.replyText('https://webhook', 'hi')).resolves.toBeUndefined()
  })

  it('200 + 无 errcode 字段视为成功(兼容)', async () => {
    const client = clientWithResponse({})
    await expect(client.replyText('https://webhook', 'hi')).resolves.toBeUndefined()
  })

  it('HTTP 非 200 仍抛错(不回归)', async () => {
    const client = clientWithResponse({ errcode: 0 }, false)
    await expect(client.replyText('https://webhook', 'hi')).rejects.toThrow()
  })
})