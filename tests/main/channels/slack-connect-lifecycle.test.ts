// =============================================================
// batch 109 — Slack 连接生命周期(mattermost batch96 同型漏网)
// ①connect 两次 await fetch 后无 stopped 复查: disconnect 期间
//   完成 fetch 仍建 WS(僵尸复活)。
// ②认证前 error/超时 reject 不 close ws 不清 this.ws: 迟到 hello
//   把状态翻回 connected,message 处理器继续投递幽灵入站。
// ③运行期 fail() 只改状态不关 ws: error 后旧连接继续喂 agent。
// 契约: 停用后不建 WS;失败路径 close+清引用;旧连接迟到帧不投递。
// =============================================================

import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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

import { createSlackAdapter } from '../../../src/main/services/channels/adapters/slack/index'

function makeCtx() {
  return {
    config: {},
    getSecret: vi.fn(async () => 'token'),
    bridge: { onMessage: vi.fn(), onStatus: vi.fn() },
    filesDir: '',
    getWin: () => undefined,
  } as never
}

async function flush(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

const authOk = { ok: true, status: 200, json: { ok: true, user_id: 'U_BOT' }, text: '' }
const connOk = { ok: true, status: 200, json: { ok: true, url: 'wss://slack.test/ws' }, text: '' }

const helloFrame = () => Buffer.from(JSON.stringify({ type: 'hello' }))
const msgFrame = (text: string) =>
  Buffer.from(
    JSON.stringify({
      envelope_id: 'e1',
      payload: {
        event: { type: 'message', text, user: 'U_TEACHER', channel: 'C1', ts: '1.2' },
      },
    }),
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.sockets.length = 0
})

describe('Slack — 连接生命周期', () => {
  it('fetch 期间 disconnect: 不建 WS 不复活', async () => {
    let releaseConn!: (v: unknown) => void
    mocks.jsonFetch
      .mockResolvedValueOnce(authOk)
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            releaseConn = r
          }),
      )
    const adapter = createSlackAdapter()
    const connecting = adapter.connect(makeCtx())
    const settled = connecting.then(
      () => 'resolved',
      () => 'rejected',
    )
    await flush()
    await adapter.disconnect()
    releaseConn(connOk)
    await settled
    await flush()
    expect(mocks.sockets.length).toBe(0)
    expect(adapter.getStatus().status).not.toBe('connected')
  })

  it('认证前 error: reject 且 close ws,迟到 hello/消息不复活不投递', async () => {
    mocks.jsonFetch.mockResolvedValueOnce(authOk).mockResolvedValueOnce(connOk)
    const adapter = createSlackAdapter()
    const ctx = makeCtx()
    const connecting = adapter.connect(ctx)
    await flush()
    const ws = mocks.sockets[0]
    ws.emit('error', new Error('ECONNRESET'))
    await expect(connecting).rejects.toThrow('ECONNRESET')
    expect(ws.closed).toBe(true)
    expect((adapter as unknown as { ws: unknown }).ws).toBeNull()
    ws.emit('message', helloFrame())
    ws.emit('message', msgFrame('幽灵'))
    await flush()
    const bridge = (ctx as { bridge: { onMessage: ReturnType<typeof vi.fn> } }).bridge
    expect(bridge.onMessage).not.toHaveBeenCalled()
    expect(adapter.getStatus().status).not.toBe('connected')
  })

  it('运行期 error: 关闭 ws,后续消息不再投递', async () => {
    mocks.jsonFetch.mockResolvedValueOnce(authOk).mockResolvedValueOnce(connOk)
    const adapter = createSlackAdapter()
    const ctx = makeCtx()
    const connecting = adapter.connect(ctx)
    await flush()
    const ws = mocks.sockets[0]
    ws.emit('message', helloFrame())
    await connecting
    ws.emit('error', new Error('socket hang up'))
    await flush()
    expect(ws.closed).toBe(true)
    const bridge = (ctx as { bridge: { onMessage: ReturnType<typeof vi.fn> } }).bridge
    bridge.onMessage.mockClear()
    ws.emit('message', msgFrame('幽灵2'))
    await flush()
    expect(bridge.onMessage).not.toHaveBeenCalled()
    expect(adapter.getStatus().status).toBe('error')
  })

  it('正常连接与入站(回归锚)', async () => {
    mocks.jsonFetch.mockResolvedValueOnce(authOk).mockResolvedValueOnce(connOk)
    const adapter = createSlackAdapter()
    const ctx = makeCtx()
    const connecting = adapter.connect(ctx)
    await flush()
    mocks.sockets[0].emit('message', helloFrame())
    await connecting
    expect(adapter.getStatus().status).toBe('connected')
    mocks.sockets[0].emit('message', msgFrame('你好'))
    await flush()
    const bridge = (ctx as { bridge: { onMessage: ReturnType<typeof vi.fn> } }).bridge
    expect(bridge.onMessage).toHaveBeenCalledTimes(1)
    await adapter.disconnect()
  })
})
