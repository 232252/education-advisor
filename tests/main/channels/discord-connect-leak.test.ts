// batch 51 — Discord connect 拒绝路径泄漏 ws+心跳
// op:9 / READY 前 error reject 不 close ws、不清心跳 → 泄漏。
// 契约: connect 失败必须关闭套接字并清空心跳定时器。

import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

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

describe('Discord connect — 失败路径清理', () => {
  it('op:9 IDENTIFY 拒绝: 关闭套接字并清空心跳', async () => {
    mocks.sockets.length = 0
    mocks.jsonFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('/users/@me')) return { ok: true, status: 200, json: {}, text: '' }
      return { ok: true, status: 200, json: { url: 'wss://gw.test' }, text: '' }
    })
    const adapter = createDiscordAdapter()
    const connecting = adapter.connect(makeCtx())
    await flush()
    const ws = mocks.sockets[0]
    expect(ws).toBeTruthy()
    // op:10 HELLO → 启动心跳 + 发 IDENTIFY
    ws.emit('message', Buffer.from(JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } })))
    await flush()
    const priv = adapter as unknown as { heartbeatTimer: unknown }
    expect(priv.heartbeatTimer).not.toBeNull()
    // op:9 → connect 必须拒绝,且清理套接字与心跳
    ws.emit('message', Buffer.from(JSON.stringify({ op: 9 })))
    await expect(connecting).rejects.toThrow(/IDENTIFY/)
    expect(ws.closed).toBe(true)
    expect(priv.heartbeatTimer).toBeNull()
  })

  it('READY 前 error: 同样关闭套接字并清空心跳', async () => {
    mocks.sockets.length = 0
    mocks.jsonFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('/users/@me')) return { ok: true, status: 200, json: {}, text: '' }
      return { ok: true, status: 200, json: { url: 'wss://gw.test' }, text: '' }
    })
    const adapter = createDiscordAdapter()
    const connecting = adapter.connect(makeCtx())
    await flush()
    const ws = mocks.sockets[0]
    ws.emit('message', Buffer.from(JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } })))
    await flush()
    ws.emit('error', new Error('gateway exploded'))
    await expect(connecting).rejects.toThrow(/exploded/)
    expect(ws.closed).toBe(true)
    expect((adapter as unknown as { heartbeatTimer: unknown }).heartbeatTimer).toBeNull()
  })
})