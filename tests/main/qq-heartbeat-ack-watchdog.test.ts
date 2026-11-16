// =============================================================
// batch 85 — QQ 网关心跳 ACK 看门狗(半开连接僵尸)
// 缺陷: 只发 op1 心跳,QQ_OP_HEARTBEAT_ACK(op11) 定义后从未消费。
// TCP 半开(无 close 事件)时永不重连,消息静默丢失。
// 契约: 连续 2 个心跳周期未收 ACK → 主动 close 走既有退避重连;
// 收到 ACK 重置计数;正常 ACK 往返不触发重连。
// setInterval 间谍捕获回调手动驱动,不依赖真实时序。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/services/channels/adapters/qq/token', () => ({
  fetchQqAccessToken: async () => ({ accessToken: 'tok', expiresAt: Date.now() + 3600_000 }),
  fetchQqGatewayUrl: async () => 'wss://fake.gateway',
}))

class FakeWs {
  readyState = 1
  sent: string[] = []
  closed = 0
  private handlers = new Map<string, Array<(...args: unknown[]) => void>>()
  on(event: string, fn: (...args: unknown[]) => void): this {
    const arr = this.handlers.get(event) ?? []
    arr.push(fn)
    this.handlers.set(event, arr)
    return this
  }
  off(event: string, fn: (...args: unknown[]) => void): this {
    this.handlers.set(
      event,
      (this.handlers.get(event) ?? []).filter((f) => f !== fn),
    )
    return this
  }
  emit(event: string, ...args: unknown[]): void {
    for (const fn of [...(this.handlers.get(event) ?? [])]) fn(...args)
  }
  send(data: string): void {
    this.sent.push(data)
  }
  close(): void {
    this.closed++
    this.emit('close', 1000, Buffer.from(''))
  }
}

import { QqGatewayClient } from '../../src/main/services/channels/adapters/qq/gateway'

describe('QqGatewayClient — 心跳 ACK 看门狗', () => {
  let ws: FakeWs
  let client: QqGatewayClient
  let heartbeatFns: Array<() => void>
  let setIntervalSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    heartbeatFns = []
    setIntervalSpy = vi
      .spyOn(globalThis, 'setInterval')
      .mockImplementation((fn: unknown, _ms?: number) => {
        heartbeatFns.push(fn as () => void)
        return 999 as unknown as ReturnType<typeof setInterval>
      })
    ws = new FakeWs()
    client = new QqGatewayClient({
      appId: 'app',
      clientSecret: 'secret',
      wsFactory: () => ws,
      onDispatch: () => {},
    })
  })

  afterEach(() => {
    client.stop()
    setIntervalSpy.mockRestore()
  })

  async function connectAndHello(): Promise<void> {
    const p = client.connect()
    for (let i = 0; i < 10; i++) await Promise.resolve()
    ws.emit('open')
    await p
    ws.emit('message', JSON.stringify({ op: 10, d: { heartbeat_interval: 41250 } }))
  }

  const tick = () => {
    for (const fn of heartbeatFns) fn()
  }

  it('连续 2 个周期无 ACK → 主动关闭走重连', async () => {
    await connectAndHello()
    expect(ws.closed).toBe(0)
    tick() // 第 1 拍: 发心跳,等 ACK
    expect(ws.closed).toBe(0)
    tick() // 第 2 拍: 上一拍无 ACK,再宽限一拍
    expect(ws.closed).toBe(0)
    tick() // 第 3 拍: 连续 2 拍无 ACK → 判定半开,关闭
    expect(ws.closed).toBeGreaterThanOrEqual(1)
  })

  it('ACK 正常往返 → 永不触发看门狗(回归锚)', async () => {
    await connectAndHello()
    for (let i = 0; i < 10; i++) {
      tick()
      ws.emit('message', JSON.stringify({ op: 11 }))
    }
    expect(ws.closed).toBe(0)
    // 心跳帧确实发出(op1)
    const beats = ws.sent.map((s) => JSON.parse(s)).filter((p) => p.op === 1)
    expect(beats.length).toBe(10)
  })

  it('偶发丢一拍 ACK 后恢复 → 不重连', async () => {
    await connectAndHello()
    tick() // 第 1 拍无 ACK(missed=1)
    ws.emit('message', JSON.stringify({ op: 11 })) // ACK 在下一拍判定前到达
    tick()
    tick()
    ws.emit('message', JSON.stringify({ op: 11 }))
    expect(ws.closed).toBe(0)
  })
})
