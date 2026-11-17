// =============================================================
// batch 96 — Mattermost 认证失败/超时不清理 ws(泄漏+状态复活)
// error/超时 reject 不 close 不清 this.ws;迟到 hello 仍把状态翻回
// connected 并转发幽灵入站(mqtt batch56 同型已修,此处漏网)。
// 契约: 认证前 error/超时 → close+清引用;旧连接迟到帧不改状态不投递。
// =============================================================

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
  sent: string[] = []
  closed = false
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

import { createMattermostAdapter } from '../../../src/main/services/channels/adapters/mattermost/index'

function makeCtx() {
  return {
    config: { baseUrl: 'https://mm.test' },
    getSecret: vi.fn(async () => 'token'),
    bridge: { onMessage: vi.fn(), onStatus: vi.fn() },
    filesDir: '',
    getWin: () => undefined,
  } as never
}

async function flush(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

describe('Mattermost — 认证失败清理', () => {
  it('认证前 error: reject 且关闭 ws,迟到 hello/posted 不复活状态', async () => {
    mocks.sockets.length = 0
    mocks.jsonFetch.mockResolvedValue({ ok: true, status: 200, json: { id: 'bot1' }, text: '' })
    const adapter = createMattermostAdapter()
    const ctx = makeCtx()
    const connecting = adapter.connect(ctx)
    await flush()
    const ws = mocks.sockets[0]
    // 不发 hello,直接 error → 认证失败
    ws.emit('error', new Error('ECONNRESET'))
    await expect(connecting).rejects.toThrow('ECONNRESET')
    // 契约: 失败连接须被关闭(不留活 ws 等迟到帧)
    expect(ws.closed).toBe(true)
    // 迟到 hello / posted: 不得把状态翻回 connected、不得投递幽灵入站
    ws.emit('message', Buffer.from(JSON.stringify({ event: 'hello' })))
    ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          event: 'posted',
          data: {
            post: JSON.stringify({ id: 'p1', user_id: 'teacher', channel_id: 'c1', message: '幽灵' }),
          },
        }),
      ),
    )
    await flush()
    const bridge = (ctx as { bridge: { onMessage: ReturnType<typeof vi.fn> } }).bridge
    expect(bridge.onMessage).not.toHaveBeenCalled()
    expect(adapter.getStatus().status).not.toBe('connected')
  })

  it('认证前 close: reject 且清理引用(回归锚,原已 reject)', async () => {
    mocks.sockets.length = 0
    mocks.jsonFetch.mockResolvedValue({ ok: true, status: 200, json: { id: 'bot1' }, text: '' })
    const adapter = createMattermostAdapter()
    const connecting = adapter.connect(makeCtx())
    await flush()
    mocks.sockets[0].close()
    await expect(connecting).rejects.toThrow(/认证前关闭|ECONN/)
    const priv = adapter as unknown as { ws: unknown }
    expect(priv.ws).toBeNull()
  })
})