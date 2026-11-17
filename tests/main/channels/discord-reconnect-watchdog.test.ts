// =============================================================
// batch 94 — Discord 无心跳 ACK 监测、断线后无任何重连
// ① 只发 op1 从不校验 op11 ACK — TCP 半开时 close 永不触发,
//    状态卡 connected,教师消息全丢(QQ batch85 同型已修,discord 漏网)。
//    契约: 连续 2 拍无 ACK 主动 close 走重连。
// ② READY 后 close 仅置 error,无重连 — 网络瞬断/合盖睡眠后渠道永久失聪。
//    契约: 非用户停止的 close → 指数退避自动重连,成功恢复 connected;
//    disconnect 落在退避窗口 → 唤醒挂起不建僵尸连接(batch80 同型)。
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

type Priv = {
  heartbeatTimer: unknown
  reconnecting: boolean
  reconnectTimer: unknown
  reconnectDelayMs: (attempt: number) => number
}

function priv(a: ReturnType<typeof createDiscordAdapter>): Priv {
  return a as unknown as Priv
}

/** 等待第 n 个套接字创建并挂好监听(connect 有两个 await,需宏任务泵) */
async function socketAt(n: number): Promise<FakeWs> {
  await waitFor(() => mocks.sockets.length > n)
  await flush()
  return mocks.sockets[n]
}

/** 完成 HELLO→IDENTIFY→READY 握手 */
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

describe('Discord — 心跳 ACK 看门狗', () => {
  it('连续 2 拍无 ACK 主动关闭连接(半开检测)', async () => {
    const adapter = createDiscordAdapter()
    priv(adapter).reconnectDelayMs = () => 60_000 // 重连挂起,聚焦看门狗
    const intervalSpy = vi.spyOn(globalThis, 'setInterval')
    const connecting = adapter.connect(makeCtx())
    const ws = await socketAt(0)
    await handshake(ws)
    await connecting
    // 捕获心跳回调手动 tick(不依赖真实时序)
    const hbCall = intervalSpy.mock.calls.find((c) => c[1] === 30000)
    expect(hbCall).toBeTruthy()
    const tick = hbCall?.[0] as () => void
    expect(ws.closed).toBe(false)
    tick() // 第 1 拍: 发 op1,missed=1
    expect(ws.sent.some((s) => JSON.parse(s).op === 1)).toBe(true)
    expect(ws.closed).toBe(false)
    tick() // 第 2 拍: 仍无 ACK → 主动 close
    expect(ws.closed).toBe(true)
    await adapter.disconnect()
    intervalSpy.mockRestore()
  })

  it('ACK 到达后计数清零,偶发丢拍不误杀(回归锚)', async () => {
    const adapter = createDiscordAdapter()
    priv(adapter).reconnectDelayMs = () => 60_000
    const intervalSpy = vi.spyOn(globalThis, 'setInterval')
    const connecting = adapter.connect(makeCtx())
    const ws = await socketAt(0)
    await handshake(ws)
    await connecting
    const hbCall = intervalSpy.mock.calls.find((c) => c[1] === 30000)
    const tick = hbCall?.[0] as () => void
    tick() // missed=1
    ws.emit('message', Buffer.from(JSON.stringify({ op: 11 }))) // ACK 清零
    await flush()
    tick() // missed=1(重新累计)
    expect(ws.closed).toBe(false)
    ws.emit('message', Buffer.from(JSON.stringify({ op: 11 })))
    await flush()
    tick()
    expect(ws.closed).toBe(false)
    await adapter.disconnect()
    intervalSpy.mockRestore()
  })
})

describe('Discord — 断线自动重连', () => {
  it('READY 后 close: 退避重连恢复 connected', async () => {
    const adapter = createDiscordAdapter()
    priv(adapter).reconnectDelayMs = () => 10
    const connecting = adapter.connect(makeCtx())
    const ws = await socketAt(0)
    await handshake(ws)
    await connecting
    expect(adapter.getStatus().status).toBe('connected')
    // 运行期断线
    ws.close()
    const ws2 = await socketAt(1)
    await handshake(ws2)
    await waitFor(() => adapter.getStatus().status === 'connected')
    await adapter.disconnect()
  })

  it('disconnect 落在退避窗口: 唤醒挂起,不建僵尸连接', async () => {
    const adapter = createDiscordAdapter()
    priv(adapter).reconnectDelayMs = () => 60_000
    const connecting = adapter.connect(makeCtx())
    const ws = await socketAt(0)
    await handshake(ws)
    await connecting
    ws.close()
    await waitFor(() => priv(adapter).reconnecting === true)
    await adapter.disconnect()
    expect(priv(adapter).reconnecting).toBe(false)
    expect(priv(adapter).reconnectTimer).toBeNull()
    await new Promise((r) => setTimeout(r, 50))
    expect(mocks.sockets.length).toBe(1)
    expect(adapter.getStatus().status).toBe('disabled')
  })

  it('用户 disconnect 触发的 close 不重连(回归锚)', async () => {
    const adapter = createDiscordAdapter()
    priv(adapter).reconnectDelayMs = () => 10
    const connecting = adapter.connect(makeCtx())
    const ws = await socketAt(0)
    await handshake(ws)
    await connecting
    await adapter.disconnect()
    await new Promise((r) => setTimeout(r, 50))
    expect(mocks.sockets.length).toBe(1)
  })
})
