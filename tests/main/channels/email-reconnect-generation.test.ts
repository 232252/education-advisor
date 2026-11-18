// =============================================================
// batch 97 — email 重连协程无代数守卫(batch92 遗留死字段 connGeneration)
// 窗口: 旧连接 close → 退避重连在途(connect 挂起) → disconnect(gen++)
// → 立即重新 connect(新客户端接管) → 旧 connect 迟到返回:
// ① reconnectAttempts=0 抹掉新连接计数;
// ② 无条件上报 connected 覆盖新连接真实状态(新连接失败也假报已就绪);
// ③ finally reconnecting=false + scheduleReconnect 在新连接存活时
//    再建一条 IMAP 连接 → 双连接双投递。
// 契约: 旧代数协程醒来即退 — 不改状态/不发事件/不续退避/不建连接。
// 参照: wecom batch49 / telegram batch80 / matrix batch57 代数守卫。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  clients: [] as Array<Record<string, unknown>>,
  connectFails: { count: 0 },
  hangConnectFrom: { index: -1 },
}))

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const nodemailerStub = {
  createTransport: () => ({
    verify: async () => true,
    sendMail: async () => ({ messageId: 'u1@im.wechat' }),
  }),
}
vi.mock('nodemailer', () => ({ default: nodemailerStub, ...nodemailerStub }))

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

function makeFakeClient() {
  const index = h.clients.length
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>()
  let releaseHang: (() => void) | null = null
  const client = {
    usable: true,
    handlers,
    releaseHang: () => releaseHang?.(),
    emit(event: string, ...args: unknown[]) {
      for (const cb of handlers.get(event) ?? []) cb(...args)
    },
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      const list = handlers.get(event) ?? []
      list.push(cb)
      handlers.set(event, list)
    }),
    connect: vi.fn(async () => {
      if (h.hangConnectFrom.index >= 0 && index >= h.hangConnectFrom.index) {
        await new Promise<void>((resolve) => {
          releaseHang = resolve
        })
      }
      if (h.connectFails.count > 0) {
        h.connectFails.count--
        throw new Error('connect refused')
      }
    }),
    logout: vi.fn(async () => undefined),
    mailboxOpen: vi.fn(async () => ({ exists: 0, uidNext: 100 })),
    idle: vi.fn(() => new Promise<void>(() => {})),
    fetch: vi.fn(() => emptyAsyncIterable()),
    messageFlagsAdd: vi.fn(async () => true),
  }
  h.clients.push(client as unknown as Record<string, unknown>)
  return client
}

vi.mock('imapflow', () => ({
  ImapFlow: vi.fn(function ImapFlowStub() {
    return makeFakeClient()
  }),
}))

import { EmailChannelAdapter } from '../../../src/main/services/channels/adapters/email/index'

function makeCtx() {
  return {
    config: {
      imapHost: 'imap.mail.test',
      smtpHost: 'smtp.mail.test',
      username: 'u1@im.wechat',
      pollIntervalSec: 15,
    },
    getSecret: vi.fn(async () => 'secret'),
    bridge: { onStatus: vi.fn(), onMessage: vi.fn() },
  }
}

type Ctx = ReturnType<typeof makeCtx>
type FakeClient = ReturnType<typeof makeFakeClient>

async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 10))
  }
}

type Internals = {
  imap: unknown
  reconnecting: boolean
  reconnectAttempts: number
  reconnectDelayMs: (attempt: number) => number
}

function internals(a: EmailChannelAdapter): Internals {
  return a as unknown as Internals
}

beforeEach(() => {
  h.clients.length = 0
  h.connectFails.count = 0
  h.hangConnectFrom.index = -1
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('email — 重连协程代数守卫', () => {
  it('旧重连在途时停用并立即重连: 迟到成功不覆盖新状态/不抹计数/不建双连接', async () => {
    const adapter = new EmailChannelAdapter()
    const ctx = makeCtx()
    internals(adapter).reconnectDelayMs = () => 5
    await adapter.connect(ctx as never)
    const first = h.clients[0] as unknown as FakeClient
    // 第二个及以后的客户端 connect 挂起 → 旧重连协程停在在途窗口
    h.hangConnectFrom.index = 1
    first.usable = false
    first.emit('close')
    await waitFor(() => h.clients.length >= 2)
    const stale = h.clients[1] as unknown as FakeClient & { releaseHang: () => void }
    await waitFor(() => (stale.connect as ReturnType<typeof vi.fn>).mock.calls.length > 0)

    // 停用(代数递增)后立即重新启用 → 新客户端接管
    await adapter.disconnect()
    const connectP = adapter.connect(ctx as never)
    await waitFor(() => h.clients.length >= 3)
    const fresh = h.clients[2] as unknown as FakeClient & { releaseHang: () => void }
    // 新连接也挂起,保持"新连接在途"状态便于观察旧协程污染
    expect(adapter.getStatus().status).toBe('connecting')

    // 旧协程迟到成功
    stale.releaseHang()
    await new Promise((r) => setTimeout(r, 80))

    // ① 不得假报 connected(新连接仍在途)
    expect(adapter.getStatus().status).toBe('connecting')
    // ② 不得抹掉新代数的重连计数/状态字段
    expect(internals(adapter).reconnecting).toBe(false)
    // ③ 不得在新连接存活时再建连接(双连接双投递)
    expect(h.clients.length).toBe(3)
    // ④ 迟到的旧连接必须被收尾
    expect(stale.logout).toHaveBeenCalled()

    // 新连接正常完成后状态正确
    fresh.releaseHang()
    await connectP
    expect(adapter.getStatus().status).toBe('connected')
    expect(internals(adapter).imap).toBe(fresh)
    await adapter.disconnect()
    h.hangConnectFrom.index = -1
  })

  it('旧重连在途时仅停用: 迟到失败不改状态/不续退避(回归锚)', async () => {
    const adapter = new EmailChannelAdapter()
    const ctx = makeCtx()
    internals(adapter).reconnectDelayMs = () => 5
    await adapter.connect(ctx as never)
    const first = h.clients[0] as unknown as FakeClient
    h.hangConnectFrom.index = 1
    first.usable = false
    first.emit('close')
    await waitFor(() => h.clients.length >= 2)
    const stale = h.clients[1] as unknown as FakeClient & { releaseHang: () => void }
    await waitFor(() => (stale.connect as ReturnType<typeof vi.fn>).mock.calls.length > 0)
    await adapter.disconnect()
    const statusCalls = ctx.bridge.onStatus.mock.calls.length
    // 迟到失败(connectFails 在挂起释放后生效)
    h.connectFails.count = 1
    stale.releaseHang()
    await new Promise((r) => setTimeout(r, 80))
    expect(adapter.getStatus().status).toBe('disabled')
    // 旧协程不得再发状态事件/再建连接
    expect(ctx.bridge.onStatus.mock.calls.length).toBe(statusCalls)
    expect(h.clients.length).toBe(2)
    h.hangConnectFrom.index = -1
  })
})
