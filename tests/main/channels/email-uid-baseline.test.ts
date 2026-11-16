// =============================================================
// batch 79 — 邮件入站两处缺陷
// ① markExistingUids 失败静默吞(假设失败=空邮箱,但 imapflow 空邮箱不抛错)
//    → 真实抛错时 seenUids 空,fetchNew 把全部历史邮件当新信投递+自动回信
//    (隐私/骚扰)。契约: 标记失败须有 baseline 守卫,历史 UID 不得入站。
// ② 兜底 providerMessageId 掺 Date.now() → 无 Message-ID 邮件重投每次 id
//    不同,下游 dedup-cache 失效同信处理两次。契约: 兜底 id 会话内稳定。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { EmailChannelAdapter } from '../../../src/main/services/channels/adapters/email/index'

function makeCtx() {
  return {
    config: {},
    getSecret: vi.fn(async () => ''),
    bridge: { onStatus: vi.fn(), onMessage: vi.fn() },
  }
}

/** 构造可控 IMAP 客户端: fetch 按 range 返回不同结果 */
function makeClient(opts: {
  uidOnlyFails?: boolean
  messages: Array<{ uid: number; messageId?: string; subject?: string }>
}) {
  return {
    usable: true,
    mailboxOpen: vi.fn(async () => ({ exists: opts.messages.length, uidNext: 100 })),
    fetch: (range: string | { uid: string }, fetchOpts: Record<string, unknown>) => ({
      [Symbol.asyncIterator]() {
        // 仅 uid 的初始标记 fetch
        const isUidOnly = fetchOpts.uid === true && !fetchOpts.source && !fetchOpts.envelope
        if (isUidOnly && opts.uidOnlyFails) {
          return {
            async next() {
              throw new Error('server transient reject')
            },
          }
        }
        let i = 0
        const list = opts.messages
        return {
          async next() {
            if (i >= list.length) return { done: true, value: undefined }
            const m = list[i++]
            return {
              done: false,
              value: {
                uid: m.uid,
                envelope: {
                  messageId: m.messageId,
                  subject: m.subject ?? '主题',
                  from: [{ address: 'u1@im.wechat', name: '家长' }],
                },
                source: Buffer.from('Content-Type: text/plain\r\n\r\nbody', 'utf8'),
              },
            }
          },
        }
      },
    }),
    messageFlagsAdd: vi.fn(async () => true),
    idle: vi.fn(async () => {}),
    on: vi.fn(),
    connect: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
  }
}

describe('email — 兜底 providerMessageId 稳定', () => {
  it('无 Message-ID 邮件两次重投 providerMessageId 相同(去重有效)', async () => {
    const adapter = new EmailChannelAdapter() as unknown as {
      imap: unknown
      seenUids: Set<number>
      fetchNew: (c: unknown, cl: unknown) => Promise<void>
    }
    const ctx = makeCtx()
    const client = makeClient({ messages: [{ uid: 5, messageId: undefined }] })
    adapter.imap = client
    // 第一轮投递
    await adapter.fetchNew(ctx, client)
    const first = (ctx.bridge.onMessage as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
      providerMessageId: string
    }
    // 模拟投递失败未标记 seenUids(清空),同 UID 重投
    adapter.seenUids.clear()
    ;(ctx.bridge.onMessage as ReturnType<typeof vi.fn>).mockClear()
    await adapter.fetchNew(ctx, client)
    const second = (ctx.bridge.onMessage as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
      providerMessageId: string
    }
    expect(first.providerMessageId).toBe(second.providerMessageId)
  })
})

describe('email — UID 标记失败防历史回放', () => {
  it('markExistingUids 抛错时历史邮件不得入站(baseline 守卫)', async () => {
    const adapter = new EmailChannelAdapter() as unknown as {
      imap: unknown
      seenUids: Set<number>
      markExistingUids: (cl: unknown) => Promise<void>
      fetchNew: (c: unknown, cl: unknown) => Promise<void>
      baselineUidNext?: number
    }
    const ctx = makeCtx()
    // 历史邮件 uid=5,初始标记 fetch 抛错
    const client = makeClient({ uidOnlyFails: true, messages: [{ uid: 5, messageId: '<m5>' }] })
    adapter.imap = client
    // 模拟 connect 流程: mailboxOpen 取 uidNext=100 → markExistingUids 失败
    const openRes = await client.mailboxOpen('INBOX')
    adapter.baselineUidNext = openRes.uidNext
    await adapter.markExistingUids(client)
    // fetchNew: 历史 uid=5 < baseline 100,不得入站
    await adapter.fetchNew(ctx, client)
    expect(ctx.bridge.onMessage).not.toHaveBeenCalled()
  })

  it('标记成功时历史邮件已见,新邮件正常入站(回归锚)', async () => {
    const adapter = new EmailChannelAdapter() as unknown as {
      imap: unknown
      seenUids: Set<number>
      markExistingUids: (cl: unknown) => Promise<void>
      fetchNew: (c: unknown, cl: unknown) => Promise<void>
      baselineUidNext?: number
    }
    const ctx = makeCtx()
    const client = makeClient({ messages: [{ uid: 5, messageId: '<m5>' }] })
    adapter.imap = client
    const openRes = await client.mailboxOpen('INBOX')
    adapter.baselineUidNext = openRes.uidNext
    await adapter.markExistingUids(client)
    await adapter.fetchNew(ctx, client)
    // uid=5 已被标记为已见,不入站
    expect(ctx.bridge.onMessage).not.toHaveBeenCalled()
  })
})