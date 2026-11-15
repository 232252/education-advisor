// batch 56 — MQTT 连接错误/超时不 end 客户端泄漏
// error/超时 reject 只 clearTimeout,不 end 客户端、不清 this.client
// → 重试累积活套接字;disconnect 后 message 处理器仍转发幽灵消息。
// 契约: 失败路径 end 客户端并清引用;disconnect 后不再入站。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import 'mqtt'
import { createMqttAdapter } from '../../../src/main/services/channels/adapters/mqtt/index'

const mocks = vi.hoisted(() => ({ connect: vi.fn() }))
vi.mock('mqtt', () => ({ connect: mocks.connect }))
vi.mock('../../../src/main/utils/logger', () => ({ log: vi.fn() }))

type Handler = (...args: unknown[]) => void
class FakeMqttClient {
  handlers = new Map<string, Handler[]>()
  ended = 0
  on(event: string, cb: Handler): void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb])
  }
  subscribe(): void {}
  publish(): void {}
  end(_force: boolean, _opts: Record<string, unknown>, cb?: () => void): void {
    this.ended += 1
    cb?.()
  }
  trigger(event: string, ...args: unknown[]): void {
    for (const fn of this.handlers.get(event) ?? []) fn(...args)
  }
}

function makeCtx() {
  const onStatus = vi.fn()
  const onMessage = vi.fn()
  return {
    ctx: {
      config: {
        host: 'broker.local',
        port: 1884,
        username: 'u1',
        subscribeTopic: 'in/t',
        publishTopic: 'out/t',
        tls: false,
      },
      getSecret: vi.fn(async () => 'pw'),
      bridge: { onStatus, onMessage },
    },
    onStatus,
    onMessage,
  }
}

async function waitForConnectCalled(): Promise<void> {
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalled(), { timeout: 5000 })
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('MQTT — 连接失败清理', () => {
  let client: FakeMqttClient
  beforeEach(() => {
    vi.clearAllMocks()
    client = new FakeMqttClient()
    mocks.connect.mockReturnValue(client)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('connect error: end 客户端并清引用', async () => {
    const adapter = createMqttAdapter()
    const { ctx } = makeCtx()
    const p = adapter.connect(ctx as never)
    await waitForConnectCalled()
    client.trigger('error', new Error('auth failed'))
    await expect(p).rejects.toThrow('auth failed')
    expect(client.ended).toBe(1)
    expect((adapter as unknown as { client: unknown }).client).toBeNull()
  })

  it('disconnect 后 message 不再转发(无幽灵入站)', async () => {
    const adapter = createMqttAdapter()
    const { ctx, onMessage } = makeCtx()
    const p = adapter.connect(ctx as never)
    await waitForConnectCalled()
    client.trigger('connect')
    await p
    await adapter.disconnect()
    onMessage.mockClear()
    client.trigger('message', 'in/t', Buffer.from('ghost'))
    expect(onMessage).not.toHaveBeenCalled()
  })
})