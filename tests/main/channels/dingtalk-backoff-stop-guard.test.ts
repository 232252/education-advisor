// =============================================================
// batch 80 — dingtalk stream 退避期 stop 不得让守护永久失效
// 缺陷: scheduleReconnect 退避 `await new Promise(resolve =>
// reconnectTimer = setTimeout(resolve, delay))`;stop()→clearTimers()
// 清掉该 timer → Promise 永不 resolve,finally 不执行,reconnecting 永真。
// 再 connect() 后任何断线 scheduleReconnect 因 reconnecting 直接 return,
// 自动重连永久失效 + 挂起协程泄漏。
// 契约: stop 须唤醒挂起的退避 waiter,释放 reconnecting,再 connect 后守护恢复。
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
  closed = false
  constructor(public url: string) {
    super()
  }
  send(): void {}
  ping(): void {}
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

describe('DingtalkStreamClient — 退避期 stop 守护恢复', () => {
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

  it('退避期 stop → 再 connect 后断线仍能自动重连', async () => {
    // 首连成功
    const p = client.connect()
    await flush()
    openGate()
    await p
    expect(sockets.length).toBe(1)

    // 断线 → 进入退避守护(reconnecting=true,挂起 setTimeout)
    sockets[0].emit('close', 1006, Buffer.from(''))
    await flush()

    // 退避期间 stop(清掉退避 timer)
    client.stop()
    await flush()

    // 重新连接
    const p2 = client.connect()
    await flush()
    openGate()
    await p2
    expect(sockets.length).toBe(2)

    // 再次断线 → 守护应能调度重连(原 reconnecting 永真会直接 return)
    sockets[1].emit('close', 1006, Buffer.from(''))
    await flush()
    // 推进退避延迟,触发重连建连
    await vi.advanceTimersByTimeAsync(120000)
    await flush()
    openGate()
    await flush()

    // 守护恢复: 应新建第三个 socket(缺陷下永远停在 2)
    expect(sockets.length).toBeGreaterThanOrEqual(3)
  })

  it('正常退避重连仍工作(回归锚)', async () => {
    const p = client.connect()
    await flush()
    openGate()
    await p
    sockets[0].emit('close', 1006, Buffer.from(''))
    await flush()
    await vi.advanceTimersByTimeAsync(120000)
    await flush()
    openGate()
    await flush()
    expect(sockets.length).toBeGreaterThanOrEqual(2)
  })
})