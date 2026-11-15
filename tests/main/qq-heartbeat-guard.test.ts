// =============================================================
// batch 27 — QQ 网关 HELLO 心跳间隔脏值防护
// heartbeat_interval 为 0/负数/非数字时,Number() 得 0/NaN,
// setInterval 按 ~1ms 触发 → 心跳帧洪泛自 DoS(官方会封禁)。
// 契约: 传给 setInterval 的延迟必须是有下限的正数;脏值回落默认。
// token/gateway 两跳用 vi.mock 直接给值(免 Response 流时序),
// setInterval 用间谍捕获延迟参数,不真实调度(避免 0 间隔洪泛)。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/services/channels/adapters/qq/token', () => ({
  fetchQqAccessToken: async () => ({ accessToken: 'tok', expiresAt: Date.now() + 3600_000 }),
  fetchQqGatewayUrl: async () => 'wss://fake.gateway',
}))

class FakeWs {
  readyState = 1
  sent: string[] = []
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
    for (const fn of this.handlers.get(event) ?? []) fn(...args)
  }
  send(data: string): void {
    this.sent.push(data)
  }
  close(): void {
    this.emit('close', 1000, Buffer.from(''))
  }
}

import { QqGatewayClient } from '../../src/main/services/channels/adapters/qq/gateway'

describe('QqGatewayClient — HELLO 心跳间隔守卫', () => {
  let ws: FakeWs
  let client: QqGatewayClient
  let intervalDelays: number[]
  let setIntervalSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    intervalDelays = []
    // 捕获延迟参数,返回哑 id,不真实调度 → 0/NaN 间隔也不会洪泛
    setIntervalSpy = vi
      .spyOn(globalThis, 'setInterval')
      .mockImplementation((_fn: unknown, ms?: number) => {
        intervalDelays.push(Number(ms))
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

  async function connectAndHello(interval: unknown): Promise<void> {
    const p = client.connect()
    // token/gateway 两跳(mock async)的微任务
    for (let i = 0; i < 10; i++) await Promise.resolve()
    ws.emit('open')
    await p
    ws.emit('message', JSON.stringify({ op: 10, d: { heartbeat_interval: interval } }))
  }

  it('heartbeat_interval=0 → 回落正数默认,不把 0 交给 setInterval', async () => {
    await connectAndHello(0)
    expect(intervalDelays.length).toBe(1)
    expect(intervalDelays[0]).toBeGreaterThan(0)
    expect(Number.isFinite(intervalDelays[0])).toBe(true)
  })

  it('heartbeat_interval 非数字("abc") → 回落正数默认,不 NaN', async () => {
    await connectAndHello('abc')
    expect(intervalDelays.length).toBe(1)
    expect(intervalDelays[0]).toBeGreaterThan(0)
    expect(Number.isFinite(intervalDelays[0])).toBe(true)
  })

  it('负数 → 回落正数默认', async () => {
    await connectAndHello(-5)
    expect(intervalDelays.length).toBe(1)
    expect(intervalDelays[0]).toBeGreaterThan(0)
  })

  it('合法正值原样使用(50ms 小间隔不被改写)', async () => {
    await connectAndHello(50)
    expect(intervalDelays).toEqual([50])
  })

  it('缺省字段 → 默认 41250', async () => {
    await connectAndHello(undefined)
    expect(intervalDelays).toEqual([41250])
  })
})