// batch 73 — MQTT 运行期断线必须转 error 并拒绝发送
// 缺陷: 只监听 connect/error/message,无 close/offline(reconnectPeriod:0
// 不自动重连)。broker 断开只发 close → status 停留 connected、client 非空,
// sendReply/push 向死客户端 publish 返回 {} 假成功,回复静默丢失。
// 契约: 运行期 close/offline → 状态 error+清 client+end;发送须抛错。

import { beforeEach, describe, expect, it, vi } from 'vitest'
import 'mqtt'
import { createMqttAdapter } from '../../../src/main/services/channels/adapters/mqtt/index'

const mocks = vi.hoisted(() => ({ connect: vi.fn() }))
vi.mock('mqtt', () => ({ connect: mocks.connect }))
vi.mock('../../../src/main/utils/logger', () => ({ log: vi.fn() }))

type Handler = (...args: unknown[]) => void
class FakeMqttClient {
  handlers = new Map<string, Handler[]>()
  ended = 0
  publishCalls: Array<{ topic: string; payload: string }> = []
  on(event: string, cb: Handler): void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb])
  }
  subscribe(): void {}
  publish(topic: string, payload: string, cb?: (err?: Error | null) => void): void {
    this.publishCalls.push({ topic, payload })
    // batch109: 产品代码等发布回调确认,桩须模拟 mqtt.js 成功回调
    cb?.(null)
  }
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

async function connectAdapter() {
  const adapter = createMqttAdapter()
  const { ctx, onStatus, onMessage } = makeCtx()
  const client = new FakeMqttClient()
  mocks.connect.mockReturnValue(client)
  const p = adapter.connect(ctx as never)
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalled(), { timeout: 5000 })
  for (let i = 0; i < 10; i++) await Promise.resolve()
  client.trigger('connect')
  await p
  return { adapter, client, onStatus, onMessage }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('MQTT — 运行期断线状态与发送守卫', () => {
  it('连接成功后 broker close → 状态转 error 并清 client', async () => {
    const { adapter, client, onStatus } = await connectAdapter()
    expect(adapter.getStatus().status).toBe('connected')
    client.trigger('close')
    expect(adapter.getStatus().status).toBe('error')
    expect((adapter as unknown as { client: unknown }).client).toBeNull()
    const last = onStatus.mock.calls.at(-1)?.[0] as { status: string }
    expect(last.status).toBe('error')
  })

  it('连接成功后 offline → 状态转 error(不假连接)', async () => {
    const { adapter, client } = await connectAdapter()
    client.trigger('offline')
    expect(adapter.getStatus().status).toBe('error')
  })

  it('断线后 sendReply 抛错而非假成功', async () => {
    const { adapter, client } = await connectAdapter()
    client.trigger('close')
    await expect(
      adapter.sendReply({} as never, { kind: 'text', text: '回复' } as never),
    ).rejects.toThrow()
    expect(client.publishCalls.length).toBe(0)
  })

  it('断线后 push 抛错而非假成功', async () => {
    const { adapter, client } = await connectAdapter()
    client.trigger('close')
    await expect(
      adapter.push({ chatId: 'out/t' } as never, { kind: 'text', text: '推送' } as never),
    ).rejects.toThrow()
    expect(client.publishCalls.length).toBe(0)
  })

  it('断线后迟到 message 不转发(无幽灵入站)', async () => {
    const { adapter, client, onMessage } = await connectAdapter()
    client.trigger('close')
    onMessage.mockClear()
    client.trigger('message', 'in/t', Buffer.from('ghost'))
    expect(onMessage).not.toHaveBeenCalled()
    void adapter
  })

  it('在线时 sendReply 正常发布(回归锚)', async () => {
    const { adapter, client } = await connectAdapter()
    await adapter.sendReply({} as never, { kind: 'text', text: '正常回复' } as never)
    expect(client.publishCalls).toEqual([{ topic: 'out/t', payload: '正常回复' }])
    expect(adapter.getStatus().status).toBe('connected')
  })

  it('用户 disconnect 触发的 close 不改写 disabled 状态(回归锚)', async () => {
    const { adapter, client } = await connectAdapter()
    await adapter.disconnect()
    client.trigger('close')
    expect(adapter.getStatus().status).toBe('disabled')
  })
})