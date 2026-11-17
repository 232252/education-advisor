// =============================================================
// batch 92 — email IMAP 运行期断线永不重连
// imapflow 不自动重连: 断线后 usable=false,idle catch 降级 startPoll,
// poll tick 因 !usable 静默跳过 → 定时器空转、status 恒 connected,
// 渠道静默死掉(UI 无任何感知,error 事件只打日志、无 close 监听)。
// 契约:
// ① close/error 事件 → 清引用+停表+上报 error → 指数退避重建入站连接;
// ② 重建成功恢复 connected,新客户端接管(旧客户端事件不干扰);
// ③ disconnect 落在退避窗口 → 唤醒挂起 Promise,不建僵尸连接;
// ④ 连续失败达上限 → gaveUp 停试,错误状态明示需手动重连。
// 参照: wecom/ws-client batch49/80(代数守卫+reconnectWake)、mqtt batch73。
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
  // 产品用 new ImapFlow(...) — 箭头函数不可构造,须普通函数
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

function statuses(ctx: Ctx): Array<{ status: string; detail?: string }> {
  return ctx.bridge.onStatus.mock.calls.map((c) => c[0] as { status: string; detail?: string })
}

type Internals = {
  imap: unknown
  pollTimer: unknown
  reconnectTimer: unknown
  reconnecting: boolean
  gaveUp: boolean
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

afterEach(async () => {
  vi.restoreAllMocks()
})

describe('email — IMAP 断线检测与自动重连', () => {
  it('close 事件: 清引用停表+上报 error+退避后重建入站恢复 connected', async () => {
    const adapter = new EmailChannelAdapter()
    const ctx = makeCtx()
    // 缩短退避便于测试(生产默认 5s 起步)
    internals(adapter).reconnectDelayMs = () => 10
    await adapter.connect(ctx as never)
    expect(h.clients.length).toBe(1)
    const first = h.clients[0] as unknown as FakeClient
    expect(adapter.getStatus().status).toBe('connected')

    // 运行期断线: imapflow 置 usable=false 并 emit close
    first.usable = false
    first.emit('close')
    await waitFor(() => h.clients.length >= 2)
    await waitFor(() => adapter.getStatus().status === 'connected')

    const st = statuses(ctx)
    // 断线必须让 UI 感知(error),不得恒 connected
    expect(st.some((s) => s.status === 'error')).toBe(true)
    // 旧客户端引用已清理,新客户端接管
    expect(internals(adapter).imap).not.toBe(first)
    expect(first.logout).toHaveBeenCalled()
    await adapter.disconnect()
  })

  it('error 事件同样触发重建(不只打日志)', async () => {
    const adapter = new EmailChannelAdapter()
    const ctx = makeCtx()
    internals(adapter).reconnectDelayMs = () => 10
    await adapter.connect(ctx as never)
    const first = h.clients[0] as unknown as FakeClient
    first.usable = false
    first.emit('error', new Error('socket hang up'))
    await waitFor(() => h.clients.length >= 2)
    await waitFor(() => adapter.getStatus().status === 'connected')
    await adapter.disconnect()
  })

  it('disconnect 落在退避窗口: 唤醒挂起,不建僵尸连接', async () => {
    const adapter = new EmailChannelAdapter()
    const ctx = makeCtx()
    // 长退避,确保 disconnect 落在等待窗口内
    internals(adapter).reconnectDelayMs = () => 60_000
    await adapter.connect(ctx as never)
    const first = h.clients[0] as unknown as FakeClient
    first.usable = false
    first.emit('close')
    // 已进入退避等待
    await waitFor(() => internals(adapter).reconnecting === true)
    await adapter.disconnect()
    expect(internals(adapter).reconnecting).toBe(false)
    expect(internals(adapter).reconnectTimer).toBeNull()
    // 等足几个事件循环,不得有新客户端
    await new Promise((r) => setTimeout(r, 50))
    expect(h.clients.length).toBe(1)
    expect(adapter.getStatus().status).toBe('disabled')
  })

  it('连续失败达上限: gaveUp 停试,error 状态明示', async () => {
    const adapter = new EmailChannelAdapter()
    const ctx = makeCtx()
    internals(adapter).reconnectDelayMs = () => 5
    await adapter.connect(ctx as never)
    const first = h.clients[0] as unknown as FakeClient
    // 后续所有重建 connect 都失败
    h.connectFails.count = 999
    first.usable = false
    first.emit('close')
    await waitFor(() => internals(adapter).gaveUp === true, 5000)
    const countAtGiveUp = h.clients.length
    expect(adapter.getStatus().status).toBe('error')
    // 停试后不再新建客户端
    await new Promise((r) => setTimeout(r, 60))
    expect(h.clients.length).toBe(countAtGiveUp)
    await adapter.disconnect()
    // disconnect 复位 gaveUp,允许手动重连
    expect(internals(adapter).gaveUp).toBe(false)
  })

  it('重建成功后再次断线仍能重连(计数复位)', async () => {
    const adapter = new EmailChannelAdapter()
    const ctx = makeCtx()
    internals(adapter).reconnectDelayMs = () => 5
    await adapter.connect(ctx as never)
    const first = h.clients[0] as unknown as FakeClient
    first.usable = false
    first.emit('close')
    await waitFor(() => h.clients.length >= 2)
    await waitFor(() => adapter.getStatus().status === 'connected')
    const second = h.clients[1] as unknown as FakeClient
    second.usable = false
    second.emit('close')
    await waitFor(() => h.clients.length >= 3)
    await waitFor(() => adapter.getStatus().status === 'connected')
    await adapter.disconnect()
  })

  it('重建在途时 disconnect: 新客户端建成后立即收尾,不留活连接', async () => {
    const adapter = new EmailChannelAdapter()
    const ctx = makeCtx()
    internals(adapter).reconnectDelayMs = () => 5
    await adapter.connect(ctx as never)
    const first = h.clients[0] as unknown as FakeClient
    // 第二个及以后的客户端 connect 挂起,disconnect 落在连接在途窗口
    h.hangConnectFrom.index = 1
    first.usable = false
    first.emit('close')
    await waitFor(() => h.clients.length >= 2)
    const second = h.clients[1] as unknown as FakeClient & { releaseHang: () => void }
    await waitFor(() => (second.connect as ReturnType<typeof vi.fn>).mock.calls.length > 0)
    await adapter.disconnect()
    second.releaseHang()
    await new Promise((r) => setTimeout(r, 50))
    // 迟到的连接必须被收尾
    expect(second.logout).toHaveBeenCalled()
    expect(internals(adapter).imap).toBeNull()
    expect(adapter.getStatus().status).toBe('disabled')
    h.hangConnectFrom.index = -1
  })
})
