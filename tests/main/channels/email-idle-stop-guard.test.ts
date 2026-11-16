// =============================================================
// batch 59 — email adapter 三个生命周期/投递契约
// ①IDLE 降级 catch 无停止守卫: disconnect 后 logout 使 idle() reject,
//   catch 不查 idleAbort/imap 归属即 startPoll → 已清的 pollTimer 复活
//   且永不再清,还向 UI 广播 connected(已停渠道假活)。
// ②disconnect 不清 seenUids: 换账号重连后同 UID 新邮件被当"已见"跳过。
// ③fetchNew 先标记后投递: onMessage 抛错即永久丢信(下轮 skip)。
//   契约: 投递成功才标记,失败下轮重投。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { EmailChannelAdapter } from '../../../src/main/services/channels/adapters/email/index'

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

function oneMessageIterable(uid: number): AsyncIterable<unknown> {
  return {
    [Symbol.asyncIterator]() {
      let yielded = false
      return {
        async next() {
          if (yielded) return { done: true, value: undefined }
          yielded = true
          return {
            done: false,
            value: {
              uid,
              envelope: {
                messageId: `<m${uid}@mail.test>`,
                subject: '家长来信',
                from: [{ address: 'u1@im.wechat', name: '家长' }],
              },
              source: Buffer.from('正文内容', 'utf8'),
            },
          }
        },
      }
    },
  }
}

function makeClient(fetchImpl: () => AsyncIterable<unknown>) {
  return {
    usable: true,
    fetch: vi.fn(fetchImpl),
    connect: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
    mailboxOpen: vi.fn(async () => ({})),
    idle: vi.fn(async () => undefined),
    messageFlagsAdd: vi.fn(async () => true),
    on: vi.fn(),
  }
}

function makeCtx() {
  return {
    config: { pollIntervalSec: 15 },
    getSecret: vi.fn(async () => ''),
    bridge: { onStatus: vi.fn(), onMessage: vi.fn() },
  }
}

async function flush(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

type Internals = {
  imap: unknown
  idleAbort: boolean
  seenUids: Set<number>
  pollTimer: unknown
}

function internals(adapter: EmailChannelAdapter): Internals {
  return adapter as unknown as Internals
}

function callRunIdleLoop(
  adapter: EmailChannelAdapter,
  ctx: unknown,
  client: unknown,
): Promise<void> {
  const proto = Object.getPrototypeOf(adapter) as {
    runIdleLoop: (c: unknown, cl: unknown, mb: string) => Promise<void>
  }
  return proto.runIdleLoop.call(adapter, ctx, client, 'INBOX')
}

function callFetchNew(
  adapter: EmailChannelAdapter,
  ctx: unknown,
  client: unknown,
): Promise<void> {
  const proto = Object.getPrototypeOf(adapter) as {
    fetchNew: (c: unknown, cl: unknown) => Promise<void>
  }
  return proto.fetchNew.call(adapter, ctx, client)
}

describe('EmailChannelAdapter — IDLE 停止守卫', () => {
  it('disconnect 后 idle reject 不复活轮询定时器/不广播 connected', async () => {
    const adapter = new EmailChannelAdapter()
    const state = internals(adapter)
    let rejectIdle: ((err: Error) => void) | null = null
    const client = makeClient(emptyAsyncIterable)
    client.idle = vi.fn(
      () =>
        new Promise<void>((_, rej) => {
          rejectIdle = rej
        }),
    ) as typeof client.idle
    state.imap = client
    state.idleAbort = false
    const ctx = makeCtx()

    const loop = callRunIdleLoop(adapter, ctx, client)
    await flush()
    // 循环已进入 idle 等待
    expect(client.idle).toHaveBeenCalledTimes(1)

    await adapter.disconnect()
    const statusCallsBefore = ctx.bridge.onStatus.mock.calls.length
    const intervalSpy = vi.spyOn(globalThis, 'setInterval')
    try {
      // logout 导致的 idle reject 此刻才送达 catch
      rejectIdle?.(new Error('client logged out'))
      await flush()
      await loop
      expect(intervalSpy).not.toHaveBeenCalled()
      expect(state.pollTimer).toBeNull()
      expect(ctx.bridge.onStatus.mock.calls.length).toBe(statusCallsBefore)
    } finally {
      intervalSpy.mockRestore()
    }
  })
})

describe('EmailChannelAdapter — 断连清理与投递标记', () => {
  it('disconnect 清空 seenUids(换账号重连不吞同 UID 新邮件)', async () => {
    const adapter = new EmailChannelAdapter()
    const state = internals(adapter)
    state.seenUids.add(42)
    await adapter.disconnect()
    expect(state.seenUids.size).toBe(0)
  })

  it('onMessage 抛错不标记已见,下轮重投(不永久丢信)', async () => {
    const adapter = new EmailChannelAdapter()
    const state = internals(adapter)
    const client = makeClient(() => oneMessageIterable(42))
    state.imap = client
    const ctx = makeCtx()
    ctx.bridge.onMessage.mockImplementationOnce(() => {
      throw new Error('bridge 暂时不可用')
    })

    await expect(callFetchNew(adapter, ctx, client)).rejects.toThrow('bridge 暂时不可用')
    // 第一轮投递失败 → 不得标记已见
    expect(state.seenUids.has(42)).toBe(false)

    // 第二轮重投成功
    await callFetchNew(adapter, ctx, client)
    expect(ctx.bridge.onMessage).toHaveBeenCalledTimes(2)
    expect(state.seenUids.has(42)).toBe(true)
  })
})