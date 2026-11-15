// =============================================================
// batch 40 — dingtalk stream 握手期 stop 不得仍激活连接
// openOnce 只在 fetch 后查 stopped;握手 await 期间 stop()(this.ws
// 尚为 null 无法关闭),open 后照常赋 this.ws + startKeepalive,
// interval 永不清理(僵尸连接 + keepalive 泄漏)。
// 契约: 握手完成后复查 stopped,已停止则关闭 ws 不激活/不启动 keepalive。
// =============================================================

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import {
  DingtalkStreamClient,
  type WsLike,
} from '../../../src/main/services/channels/adapters/dingtalk/stream-client'

class FakeWs extends EventEmitter implements WsLike {
  sent: string[] = []
  pinged = 0
  closed = false
  constructor(public url: string) {
    super()
  }
  send(data: string): void {
    this.sent.push(data)
  }
  ping(): void {
    this.pinged++
  }
  close(): void {
    this.closed = true
    this.emit('close', 1000, Buffer.from(''))
  }
  off(event: string, fn: (...args: unknown[]) => void): this {
    return super.off(event, fn as never)
  }
  removeAllListeners(event?: string): this {
    return super.removeAllListeners(event)
  }
}

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

describe('DingtalkStreamClient — 握手期 stop', () => {
  let sockets: FakeWs[]
  let client: DingtalkStreamClient
  let openGate: () => void

  beforeEach(() => {
    vi.useFakeTimers()
    sockets = []
    client = new DingtalkStreamClient({
      clientId: 'cid',
      clientSecret: 'csecret',
      onMessage: vi.fn(),
      fetchImpl: async () =>
        jsonResponse({ endpoint: 'wss://gw.test/connect', ticket: 'ticket-1' }),
      wsFactory: (url) => {
        const ws = new FakeWs(url)
        sockets.push(ws)
        // open 由测试手动触发(握手挂起,模拟 stop 插在握手期间)
        openGate = () => ws.emit('open')
        return ws
      },
    })
  })
  afterEach(() => {
    client.stop()
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('握手期间 stop → open 后不激活连接/不启动 keepalive', async () => {
    const p = client.connect()
    await flush() // fetch 完成,ws 已建,握手挂起(等 open)
    expect(sockets.length).toBe(1)

    // 握手期间 stop(this.ws 尚为 null)
    client.stop()

    // open 此刻到达
    openGate()
    await flush()
    await p.catch(() => {})

    // 已停止: 不得启动 keepalive(ping 计数为 0),ws 应被关闭
    await vi.advanceTimersByTimeAsync(60000)
    expect(sockets[0].pinged).toBe(0)
    expect(sockets[0].closed).toBe(true)
  })

  it('正常握手仍激活连接(回归锚)', async () => {
    const p = client.connect()
    await flush()
    openGate()
    await p
    // 正常连接: keepalive 启动后应有 ping
    await vi.advanceTimersByTimeAsync(60000)
    expect(sockets[0].pinged).toBeGreaterThan(0)
  })
})