// batch 56 — Mattermost botUserId 空时自回声无限循环
// users/me 返回 200 但无 id → botUserId='' → 自回声守卫
// (user_id === botUserId)永假,机器人自己的回复被当入站再回复。
// 契约: 无法确定机器人 id 时拒绝连接(fail-closed)。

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
  constructor(public url: string) {
    super()
  }
  send(data: string): void {
    this.sent.push(data)
  }
  close(): void {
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

/** 连接并认证,返回 ws 与 ctx */
async function connectAuthed(meJson: Record<string, unknown>) {
  mocks.sockets.length = 0
  mocks.jsonFetch.mockResolvedValue({ ok: true, status: 200, json: meJson, text: '' })
  const adapter = createMattermostAdapter()
  const ctx = makeCtx()
  const connecting = adapter.connect(ctx)
  await flush()
  const ws = mocks.sockets[0]
  ws.emit('message', Buffer.from(JSON.stringify({ event: 'hello' })))
  await connecting
  return { adapter, ws, ctx }
}

function postFrame(userId: string, message: string): Buffer {
  return Buffer.from(
    JSON.stringify({
      event: 'posted',
      data: { post: JSON.stringify({ id: 'p1', user_id: userId, channel_id: 'c1', message }) },
    }),
  )
}

describe('Mattermost — 自回声防护', () => {
  it('users/me 无 id 时拒绝连接(fail-closed,防自回声无限循环)', async () => {
    mocks.sockets.length = 0
    mocks.jsonFetch.mockResolvedValue({ ok: true, status: 200, json: {}, text: '' })
    const adapter = createMattermostAdapter()
    // 无法确定机器人 id → 自回声守卫失效,必须拒绝连接而非带病运行
    await expect(adapter.connect(makeCtx())).rejects.toThrow(/id/)
  })

  it('botUserId 已知时自己的帖子被丢弃,他人帖子正常入站', async () => {
    const { ws, ctx } = await connectAuthed({ id: 'bot1' })
    const onMessage = (ctx as { bridge: { onMessage: ReturnType<typeof vi.fn> } }).bridge.onMessage
    ws.emit('message', postFrame('bot1', '我自己的回复'))
    expect(onMessage).not.toHaveBeenCalled()
    ws.emit('message', postFrame('teacher1', '老师的问题'))
    expect(onMessage).toHaveBeenCalledTimes(1)
  })
})