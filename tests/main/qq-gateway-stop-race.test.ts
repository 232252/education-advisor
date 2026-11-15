// =============================================================
// batch 39 — QQ gateway connect 期间 stop 不得仍建连
// connect 入口置 stopped=false 后两次 await fetch 期间 stop()
// (置 stopped=true 清 ws)返回,fetch 完成后无 stopped 复查仍建 WS
// 并赋 this.ws,HELLO 到达后启动心跳永久泄漏(僵尸客户端)。
// 契约: fetch 完成后复查 stopped,已停止则不再建 WS/不启动心跳。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QqGatewayClient } from '../../src/main/services/channels/adapters/qq/gateway'
import type { WsLike } from '../../src/main/services/channels/adapters/qq/gateway'

const mocks = vi.hoisted(() => ({
  fetchQqAccessToken: vi.fn(),
  fetchQqGatewayUrl: vi.fn(),
}))

vi.mock('../../src/main/services/channels/adapters/qq/token', () => ({
  fetchQqAccessToken: mocks.fetchQqAccessToken,
  fetchQqGatewayUrl: mocks.fetchQqGatewayUrl,
}))

type Handler = (...args: unknown[]) => void

class FakeWs implements WsLike {
  handlers = new Map<string, Handler[]>()
  sent: string[] = []
  readyState = 1
  closed = false
  constructor(public url: string) {}
  on(event: string, fn: Handler): this {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn])
    return this
  }
  off(event: string, fn: Handler): this {
    this.handlers.set(event, (this.handlers.get(event) ?? []).filter((f) => f !== fn))
    return this
  }
  send(data: string): void {
    this.sent.push(data)
  }
  close(): void {
    this.closed = true
    this.readyState = 3
    this.trigger('close', 1000, Buffer.from(''))
  }
  trigger(event: string, ...args: unknown[]): void {
    for (const fn of this.handlers.get(event) ?? []) fn(...args)
  }
}

const sockets: FakeWs[] = []

function makeClient(): QqGatewayClient {
  sockets.length = 0
  return new QqGatewayClient({
    appId: '10086',
    clientSecret: 's',
    wsFactory: (u) => {
      const ws = new FakeWs(u)
      sockets.push(ws)
      return ws
    },
    onDispatch: vi.fn(),
  })
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('QqGatewayClient — connect 期间 stop', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    mocks.fetchQqAccessToken.mockResolvedValue({ accessToken: 'tok' })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('fetch 挂起期间 stop → resolve 后不再建 WS', async () => {
    // gateway url fetch 挂起(deferred),connect 停在第二次 await
    let resolveUrl: (v: string) => void = () => {}
    mocks.fetchQqGatewayUrl.mockImplementationOnce(
      () => new Promise<string>((r) => (resolveUrl = r)),
    )
    const client = makeClient()
    const p = client.connect()
    await flushMicrotasks()
    // 此时 token 已返回,url fetch 挂起,尚未建 WS
    expect(sockets.length).toBe(0)

    // stop 后 url fetch 才返回
    client.stop()
    resolveUrl('wss://gw')
    await flushMicrotasks()
    // 已停止: 不得建 WS(僵尸连接)
    expect(sockets.length).toBe(0)
    // connect 应收尾(不永久挂起)
    await expect(p).resolves.toBeUndefined()
  })

  it('正常连接仍建 WS(回归锚)', async () => {
    mocks.fetchQqGatewayUrl.mockResolvedValue('wss://gw')
    const client = makeClient()
    const p = client.connect()
    await flushMicrotasks()
    expect(sockets.length).toBe(1)
    sockets[0].trigger('open')
    await p
    client.stop()
  })
})