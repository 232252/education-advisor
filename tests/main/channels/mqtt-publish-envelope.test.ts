// =============================================================
// batch 109 — MQTT sendReply/push 发布假成功
// publish 不等回调直接返回 {}: broker ACL 拒发/断线竞态窗口内
// 发布失败异步走 error 事件,回复已报成功但实际丢失。
// 契约: publish 回调带错误 → sendReply/push reject;成功 → 正常返回。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import 'mqtt'
import { createMqttAdapter } from '../../../src/main/services/channels/adapters/mqtt/index'

const mocks = vi.hoisted(() => ({ connect: vi.fn() }))
vi.mock('mqtt', () => ({ connect: mocks.connect }))
vi.mock('../../../src/main/utils/logger', () => ({ log: vi.fn() }))

type Handler = (...args: unknown[]) => void
class FakeMqttClient {
  handlers = new Map<string, Handler[]>()
  publishError: Error | null = null
  on(event: string, cb: Handler): void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb])
  }
  subscribe(): void {}
  publish(_topic: string, _payload: string, cb?: (err?: Error | null) => void): void {
    cb?.(this.publishError)
  }
  end(_force: boolean, _opts: Record<string, unknown>, cb?: () => void): void {
    cb?.()
  }
  trigger(event: string, ...args: unknown[]): void {
    for (const fn of this.handlers.get(event) ?? []) fn(...args)
  }
}

function makeCtx() {
  return {
    config: {
      host: 'broker.local',
      port: 1884,
      subscribeTopic: 'in/t',
      publishTopic: 'out/t',
      tls: false,
    },
    getSecret: vi.fn(async () => 'pw'),
    bridge: { onStatus: vi.fn(), onMessage: vi.fn() },
  } as never
}

async function connectedAdapter() {
  const adapter = createMqttAdapter()
  const p = adapter.connect(makeCtx())
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalled(), { timeout: 5000 })
  for (let i = 0; i < 10; i++) await Promise.resolve()
  client.trigger('connect')
  await p
  return adapter
}

let client: FakeMqttClient
beforeEach(() => {
  vi.clearAllMocks()
  client = new FakeMqttClient()
  mocks.connect.mockReturnValue(client)
})

const inbound = { chat: { id: 'in/t' } } as never
const content = { text: '回复正文' } as never

describe('MQTT — 发布回调信封', () => {
  it('sendReply: publish 失败 → reject 不假成功', async () => {
    const adapter = await connectedAdapter()
    client.publishError = new Error('Publish refused: not authorized')
    await expect(adapter.sendReply(inbound, content)).rejects.toThrow(/not authorized/)
  })

  it('push: publish 失败 → reject 不假成功', async () => {
    const adapter = await connectedAdapter()
    client.publishError = new Error('Connection closed')
    await expect(adapter.push({ chatId: 'out/t' } as never, content)).rejects.toThrow(
      /Connection closed/,
    )
  })

  it('publish 成功 → 正常返回(回归锚)', async () => {
    const adapter = await connectedAdapter()
    await expect(adapter.sendReply(inbound, content)).resolves.toEqual({})
    await expect(adapter.push({ chatId: 'out/t' } as never, content)).resolves.toEqual({})
  })
})
