// =============================================================
// batch 108 — Discord 重连成功后无限续建双连接
// scheduleReconnect finally 无条件续退避: 成功路径也再 schedule,
// connect 直接 this.ws=ws 覆盖旧活 WS 不关闭 → 每次重连成功 5s 后
// 再建一条,Gateway 连接无限累积 MESSAGE_CREATE N 倍投递。
// 契约: 重连成功后不再续建;失败才续退避。
// =============================================================

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const mocks = vi.hoisted(() => ({
  jsonFetch: vi.fn(),
  sockets: [] as FakeWs[],
}))

vi.mock('../../../src/main/services/channels/adapters/_shared/bot-http', () => ({
  jsonFetch: mocks.jsonFetch,
  outboundText: (c: { text: string }) => c.text,
  proxyHint: () => '',
}))

vi.mock('ws', () => ({
  default: class {
    constructor(url: string) {
      const ws = new FakeWs(url)
      mocks.sockets.push(ws)
      queueMicrotask(() => ws.emit('open'))
      return ws
    }
  },
}))

class FakeWs extends EventEmitter {
  closed = false
  sent: string[] = []
  constructor(public url: string) {
    super()
  }
  send(data: string): void {
    this.sent.push(data)
  }
  close(): void {
    if (this.closed) return
    this.closed = true
    this.emit('close', 1000, Buffer.from(''))
  }
}

import { createDiscordAdapter } from '../../../src/main/services/channels/adapters/discord/index'

function makeCtx() {
  return {
    config: {},
    getSecret: async () => 'test-token',
    bridge: { onMessage: vi.fn(), onStatus: vi.fn() },
    filesDir: '',
    getWin: () => undefined,
  } as never
}

async function flush(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 10))
  }
}

type Priv = { reconnectDelayMs: (attempt: number) => number }
function priv(a: ReturnType<typeof createDiscordAdapter>): Priv {
  return a as unknown as Priv
}

async function socketAt(n: number): Promise<FakeWs> {
  await waitFor(() => mocks.sockets.length > n)
  await flush()
  return mocks.sockets[n]
}

async function handshake(ws: FakeWs): Promise<void> {
  ws.emit('message', Buffer.from(JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } })))
  await flush()
  ws.emit('message', Buffer.from(JSON.stringify({ op: 0, t: 'READY', s: 1, d: {} })))
  await flush()
}

beforeEach(() => {
  mocks.sockets.length = 0
  mocks.jsonFetch.mockImplementation(async (url: string) => {
    if (String(url).includes('/users/@me')) return { ok: true, status: 200, json: {}, text: '' }
    return { ok: true, status: 200, json: { url: 'wss://gw.test' }, text: '' }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Discord — 重连成功不续建', () => {
  it('断线重连成功后不再新建连接(缺陷形态: 成功也续退避无限累积)', async () => {
    const adapter = createDiscordAdapter()
    priv(adapter).reconnectDelayMs = () => 10
    const ctx = makeCtx()
    const connecting = adapter.connect(ctx)
    const ws1 = await socketAt(0)
    await handshake(ws1)
    await connecting
    expect(adapter.getStatus().status).toBe('connected')

    // 断线 → 重连
    ws1.close()
    const ws2 = await socketAt(1)
    await handshake(ws2)
    await waitFor(() => adapter.getStatus().status === 'connected')

    // 等足多个退避周期: 成功后不得再建第三条
    await new Promise((r) => setTimeout(r, 80))
    expect(mocks.sockets.length).toBe(2)
    await adapter.disconnect()
  })
})
