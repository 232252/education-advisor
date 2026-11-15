// =============================================================
// email adapter — fetchNew 守卫逻辑
//
// 缺陷: `if (!client.usable && this.imap !== client) return` 用了 &&,
// 死客户端(usable=false)仍是当前 imap 时不跳过 → 对已断开的连接继续
// fetch 抛错风暴;已被替换的旧客户端(usable=true)也不跳过。
// 契约: 不可用 或 已被替换,任一成立即跳过(||)。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { EmailChannelAdapter } from '../../src/main/services/channels/adapters/email/index'

type FetchLike = (range: unknown, opts: unknown) => AsyncIterable<unknown>

function emptyAsyncIterable(): AsyncIterable<unknown> {
  return {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          return { done: true, value: undefined }
        },
      }
    },
  }
}

function makeClient(usable: boolean, fetchImpl: FetchLike) {
  return {
    usable,
    fetch: fetchImpl,
    connect: vi.fn(),
    logout: vi.fn(),
    mailboxOpen: vi.fn(),
    idle: vi.fn(),
    messageFlagsAdd: vi.fn(),
    on: vi.fn(),
  }
}

function makeCtx() {
  return {
    config: {},
    getSecret: vi.fn(async () => ''),
    bridge: { onStatus: vi.fn(), onMessage: vi.fn() },
  }
}

// fetchNew 是 private:经原型取引用直测(行为契约,不测实现细节)
function callFetchNew(adapter: unknown, ctx: unknown, client: unknown): Promise<void> {
  const proto = Object.getPrototypeOf(adapter) as { fetchNew: (c: unknown, cl: unknown) => Promise<void> }
  return proto.fetchNew.call(adapter, ctx, client)
}

describe('EmailChannelAdapter.fetchNew — 守卫', () => {
  it('死客户端(usable=false)即使仍是当前 imap 也不 fetch', async () => {
    const adapter = new EmailChannelAdapter() as unknown as { imap: unknown }
    const fetchImpl = vi.fn(emptyAsyncIterable)
    const client = makeClient(false, fetchImpl as unknown as FetchLike)
    adapter.imap = client
    await callFetchNew(adapter, makeCtx(), client)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('已被替换的旧客户端(usable=true)不 fetch', async () => {
    const adapter = new EmailChannelAdapter() as unknown as { imap: unknown }
    const fetchImpl = vi.fn(emptyAsyncIterable)
    const oldClient = makeClient(true, fetchImpl as unknown as FetchLike)
    adapter.imap = makeClient(true, vi.fn(emptyAsyncIterable) as unknown as FetchLike) // 新客户端已接管
    await callFetchNew(adapter, makeCtx(), oldClient)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('可用且当前的客户端正常 fetch', async () => {
    const adapter = new EmailChannelAdapter() as unknown as { imap: unknown }
    const fetchImpl = vi.fn(emptyAsyncIterable)
    const client = makeClient(true, fetchImpl as unknown as FetchLike)
    adapter.imap = client
    await callFetchNew(adapter, makeCtx(), client)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})