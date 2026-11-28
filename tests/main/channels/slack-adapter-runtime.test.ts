// =============================================================
// batch 155 — Slack Socket Mode 适配器运行时行为(此前仅 validateConfig 有测试)
//
// 漂移巡检(scripts/test-contract-drift.mjs)提示:该测试停更 74 天期间,
// slack 适配器被改了 18 次(batch109 的"连接代数/失败统一收尾/运行期断线"等
// 关键防御全无测试)。这里把这些防御钉成契约:
//   1. 握手期间 disconnect/再次 connect → 旧协程不得把状态翻回 connected;
//   2. 失败路径统一收尾(failConnect):清 ws 引用、关连接、reject;
//   3. hello 前 close/error → reject,不留下"半连接";
//   4. 运行期 error/close → 状态 error 且关闭旧 ws(不继续投递幽灵入站);
//   5. 迟到帧(dead / 已被替换的 ws)不投递;envelope_id 必须回 ack。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  // 假 WebSocket 必须定义在 hoisted 工厂里 —— vi.mock 会被提升到文件顶部,
  // 工厂引用文件后续定义的类会报 "Cannot access before initialization"。
  type Handler = (...args: unknown[]) => void
  class FakeWebSocket {
    static instances: FakeWebSocket[] = []
    handlers = new Map<string, Handler[]>()
    sent: string[] = []
    closed = 0
    constructor(public url: string) {
      FakeWebSocket.instances.push(this)
    }
    on(event: string, cb: Handler): void {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb])
    }
    send(data: string): void {
      this.sent.push(data)
    }
    close(): void {
      this.closed += 1
    }
    emit(event: string, ...args: unknown[]): void {
      for (const fn of this.handlers.get(event) ?? []) fn(...args)
    }
  }
  return { jsonFetch: vi.fn(), log: vi.fn(), FakeWebSocket }
})

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '/tmp', isPackaged: false },
}))
vi.mock('../../../src/main/services/channels/adapters/_shared/bot-http', async (importOriginal) => {
  const mod = await importOriginal<
    typeof import('../../../src/main/services/channels/adapters/_shared/bot-http')
  >()
  return { ...mod, jsonFetch: mocks.jsonFetch }
})
vi.mock('../../../src/main/utils/logger', () => ({ log: mocks.log }))
vi.mock('ws', () => ({ default: mocks.FakeWebSocket }))

import { createSlackAdapter } from '../../../src/main/services/channels/adapters/slack/index'

const FakeWebSocket = mocks.FakeWebSocket

function makeCtx(config: Record<string, unknown> = {}) {
  const onStatus = vi.fn()
  const onMessage = vi.fn()
  const ctx = {
    config,
    getSecret: vi.fn(async (field: string) =>
      field === 'botToken' ? 'xoxb-token' : 'xapp-token',
    ),
    bridge: { onStatus, onMessage },
  }
  return { ctx, onStatus, onMessage }
}

function authOk(userId = 'UBOT') {
  return { ok: true, status: 200, json: { ok: true, user_id: userId }, text: '' }
}
function connOk(url = 'wss://slack.test/socket') {
  return { ok: true, status: 200, json: { ok: true, url }, text: '' }
}

const flush = async (n = 8) => {
  for (let i = 0; i < n; i++) await Promise.resolve()
}

/** 让 connect 走到 WS 握手阶段并返回 ws 实例 */
async function connectToHandshake(ctx: ReturnType<typeof makeCtx>['ctx']) {
  mocks.jsonFetch.mockResolvedValueOnce(authOk()).mockResolvedValueOnce(connOk())
  const adapter = createSlackAdapter()
  const promise = adapter.connect(ctx as never)
  await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0))
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket
  return { adapter, promise, ws }
}

beforeEach(() => {
  vi.clearAllMocks()
  FakeWebSocket.instances = []
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Slack connect — 成功路径与状态', () => {
  it('auth.test + connections.open 成功后,hello 到达才置 connected', async () => {
    const { ctx, onStatus } = makeCtx()
    const { adapter, promise, ws } = await connectToHandshake(ctx)
    expect(adapter.getStatus().status).toBe('connecting')

    ws.emit('message', JSON.stringify({ type: 'hello' }))
    await promise
    expect(adapter.getStatus().status).toBe('connected')
    expect(onStatus).toHaveBeenCalledWith(expect.objectContaining({ status: 'connected'}))
  })

  it('bot token 无效:抛可读错误、状态 error、不建 WS', async () => {
    const { ctx } = makeCtx()
    mocks.jsonFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: { ok: false, error: 'invalid_auth' },
      text: '',
    })
    const adapter = createSlackAdapter()
    await expect(adapter.connect(ctx as never)).rejects.toThrow('Slack bot token 无效')
    expect(adapter.getStatus().status).toBe('error')
    expect(FakeWebSocket.instances).toHaveLength(0)
  })

  it('Socket Mode 打开失败(无 url):抛带指引的错误', async () => {
    const { ctx } = makeCtx()
    mocks.jsonFetch
      .mockResolvedValueOnce(authOk())
      .mockResolvedValueOnce({ ok: true, status: 200, json: { ok: true }, text: '' })
    const adapter = createSlackAdapter()
    await expect(adapter.connect(ctx as never)).rejects.toThrow('需开启 Socket Mode')
    expect(adapter.getStatus().status).toBe('error')
  })
})

describe('Slack connect — 握手期失败统一收尾', () => {
  it('hello 前 close:reject 并清理(不留下半连接)', async () => {
    const { ctx } = makeCtx()
    const { adapter, promise, ws } = await connectToHandshake(ctx)
    ws.emit('close')
    await expect(promise).rejects.toThrow('hello 前关闭')
    expect(ws.closed).toBeGreaterThan(0)
    expect(adapter.getStatus().status).toBe('error')
  })

  it('hello 前 error:reject 并用原始错误文案', async () => {
    const { ctx } = makeCtx()
    const { promise, ws } = await connectToHandshake(ctx)
    ws.emit('error', new Error('ECONNRESET'))
    await expect(promise).rejects.toThrow('ECONNRESET')
  })

  it('握手期间 disconnect:立即 reject(不等 20s 超时),状态落 disabled', async () => {
    const { ctx } = makeCtx()
    const { adapter, promise, ws } = await connectToHandshake(ctx)
    await adapter.disconnect()
    // 主动停用 → 握手立刻中断,不必等超时
    await expect(promise).rejects.toThrow('Slack 连接已取消')
    expect(adapter.getStatus().status).toBe('disabled')
    // 迟到 hello 不得把状态翻回 connected
    ws.emit('message', JSON.stringify({ type: 'hello' }))
    expect(adapter.getStatus().status).toBe('disabled')
  })

  it('主动停用不算 error:不广播 error 状态', async () => {
    const { ctx, onStatus } = makeCtx()
    const { adapter, promise } = await connectToHandshake(ctx)
    await adapter.disconnect()
    await expect(promise).rejects.toThrow('Slack 连接已取消')
    expect(onStatus).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'error' }))
  })
})

describe('Slack 入站消息', () => {
  async function connected() {
    const made = makeCtx()
    const { adapter, promise, ws } = await connectToHandshake(made.ctx)
    ws.emit('message', JSON.stringify({ type: 'hello' }))
    await promise
    return { ...made, adapter, ws }
  }

  it('人工消息:透传 + 回 envelope ack', async () => {
    const { onMessage, ws } = await connected()
    ws.emit(
      'message',
      JSON.stringify({
        type: 'events_api',
        envelope_id: 'env-1',
        payload: {
          event: { type: 'message', text: ' 你好 ', user: 'U1', channel: 'C1', channel_type: 'im', ts: '170.1' },
        },
      }),
    )
    expect(onMessage).toHaveBeenCalledTimes(1)
    expect(onMessage.mock.calls[0][0]).toMatchObject({
      channel: 'slack',
      providerMessageId: '170.1',
      chat: { id: 'C1', type: 'p2p' },
      text: ' 你好 ',
    })
    expect(ws.sent.some((s) => s.includes('env-1'))).toBe(true)
  })

  it('机器人自己/子类型/无文本/无频道/自身 user:一律不投递', async () => {
    const { onMessage, ws } = await connected()
    const baseEvent = { type: 'message', text: 'x', channel: 'C1' }
    for (const event of [
      { ...baseEvent, bot_id: 'B1' },
      { ...baseEvent, subtype: 'bot_message' },
      { ...baseEvent, text: '   ' },
      { ...baseEvent, channel: undefined },
      { ...baseEvent, user: 'UBOT' }, // botUserId 来自 auth.test
    ]) {
      ws.emit('message', JSON.stringify({ payload: { event } }))
    }
    expect(onMessage).not.toHaveBeenCalled()
  })

  it('运行期 error:状态 error 且关闭旧 ws', async () => {
    const { adapter, ws, onStatus } = await connected()
    ws.emit('error', new Error('socket died'))
    expect(adapter.getStatus().status).toBe('error')
    expect(ws.closed).toBeGreaterThan(0)
    expect(onStatus).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'error' }))
  })

  it('运行期 close(非主动停用):状态转 error,迟到帧不投递', async () => {
    const { adapter, ws, onMessage } = await connected()
    ws.emit('close')
    expect(adapter.getStatus().status).toBe('error')
    ws.emit(
      'message',
      JSON.stringify({ payload: { event: { type: 'message', text: 'ghost', channel: 'C1' } } }),
    )
    expect(onMessage).not.toHaveBeenCalled()
  })

  it('主动 disconnect 后的 close 不误报 error', async () => {
    const { adapter, ws } = await connected()
    await adapter.disconnect()
    ws.emit('close')
    expect(adapter.getStatus().status).toBe('disabled')
  })
})

describe('Slack push — 发送与错误', () => {
  it('未连接(botToken 空)直接拒绝', async () => {
    const adapter = createSlackAdapter()
    await expect(
      adapter.push({ chatId: 'C1' } as never, { text: 'hi' } as never),
    ).rejects.toThrow('Slack 未连接')
  })

  it('缺 channel 拒绝;成功返回 ts;API ok:false 抛业务错误', async () => {
    const adapter = createSlackAdapter()
    const { ctx } = makeCtx()
    mocks.jsonFetch.mockResolvedValueOnce(authOk()).mockResolvedValueOnce(connOk())
    const p = adapter.connect(ctx as never)
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0))
    ;(FakeWebSocket.instances[0] as FakeWebSocket).emit('message', JSON.stringify({ type: 'hello' }))
    await p

    await expect(adapter.push({} as never, { text: 'x' } as never)).rejects.toThrow('缺少 channel')

    mocks.jsonFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: { ok: true, ts: '170.2' },
      text: '',
    })
    await expect(adapter.push({ chatId: 'C1' } as never, { text: 'hi' } as never)).resolves.toEqual({
      messageId: '170.2',
    })

    mocks.jsonFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: { ok: false, error: 'channel_not_found' },
      text: '',
    })
    await expect(adapter.push({ chatId: 'C1' } as never, { text: 'hi' } as never)).rejects.toThrow(
      'channel_not_found',
    )
  })
})
