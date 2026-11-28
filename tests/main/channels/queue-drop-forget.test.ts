// =============================================================
// batch 96 — 队列满丢弃未撤销去重 → 平台重投静默丢失(数据丢失)
// batch85 只修了 weixin;feishu/qq/wecom/dingtalk 同型漏网:
// remember 先于 submit,丢弃后平台重投同 id 被「已见」跳过,
// 繁忙提示后无补救。契约: drop 分支 forget,重投可再处理/再回繁忙。
// =============================================================

import { fileTmpDir } from '../helpers/temp-dir'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  // 通用
  runAgentStreaming: vi.fn(),
  onPlaceholder: vi.fn(),
  onBatch: vi.fn(async () => {}),
  onDrop: vi.fn(async () => {}),
  getPath: vi.fn((n: string) => join(fileTmpDir(), 'drop-forget-default', n)),
  // qq
  qqValidate: vi.fn(async () => null),
  qqReplyText: vi.fn(async () => {}),
  gatewayConnect: vi.fn(),
  gatewayStop: vi.fn(),
  // feishu
  sendReply: vi.fn(async () => {}),
  // dingtalk requests 由 makeFetch 记录
}))

let qqDispatch: ((t: string, d: unknown) => void) | null = null
let dingtalkSockets: FakeWs[] = []
let wecomSockets: FakeWs[] = []

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, isPackaged: false },
  powerMonitor: new EventEmitter(),
  BrowserWindow: class {},
}))
vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
vi.mock('../../../src/main/services/channels/bridge/agent-runner', () => ({
  runAgentStreaming: mocks.runAgentStreaming,
  runAgentAndCollect: vi.fn(),
}))
vi.mock('../../../src/main/services/channels/bridge/command-context', () => ({
  createCommandContext: () => ({}),
}))
vi.mock('../../../src/main/services/channels/bridge/pipeline', () => ({
  createChannelPipeline: () => ({
    onPlaceholder: mocks.onPlaceholder,
    onBatch: mocks.onBatch,
    onDrop: mocks.onDrop,
  }),
}))
vi.mock('../../../src/main/services/channels/runtime/attachment-store', () => ({
  writeAttachmentBytes: vi.fn(async () => ({ ok: true, saved: { name: 'f', path: 'p', bytes: 1 } })),
  cleanExpiredFiles: vi.fn(async () => {}),
  formatBytes: (n: number) => `${n}B`,
}))
// qq
vi.mock('../../../src/main/services/channels/adapters/qq/api', () => ({
  QqApiClient: class {
    validateCredentials = mocks.qqValidate
    replyText = mocks.qqReplyText
    replyOutbound = vi.fn(async () => {})
  },
}))
vi.mock('../../../src/main/services/channels/adapters/qq/gateway', () => ({
  QqGatewayClient: class extends EventEmitter {
    constructor(opts: { onDispatch: (t: string, d: unknown) => void }) {
      super()
      qqDispatch = opts.onDispatch
    }
    connect = mocks.gatewayConnect
    stop = mocks.gatewayStop
  },
}))
vi.mock('../../../src/main/services/channels/adapters/qq/reply-session', () => ({
  createQqReplySession: vi.fn(() => ({ fail: vi.fn(async () => {}) })),
}))
// feishu: 只 mock 出站回复,事件回调/解析/去重用真实实现
vi.mock('../../../src/main/services/channels/adapters/feishu/reply', () => ({
  sendReply: mocks.sendReply,
}))

import { createMessageReceiveHandler } from '../../../src/main/services/channels/adapters/feishu/event-handler'
import { MessageDedupCache } from '../../../src/main/services/channels/runtime/dedup-cache'
import { ChatMessageQueue } from '../../../src/main/services/channels/runtime/chat-queue'
import { qqBotService } from '../../../src/main/services/channels/adapters/qq/connection'
import { dingtalkBotService } from '../../../src/main/services/channels/adapters/dingtalk/connection'
import { wecomBotService } from '../../../src/main/services/channels/adapters/wecom/connection'
import type { WsLike } from '../../../src/main/services/channels/adapters/dingtalk/stream-client'

class FakeWs extends EventEmitter implements WsLike {
  sent: string[] = []
  closed = false
  constructor(public url: string) {
    super()
  }
  send(d: string): void {
    this.sent.push(d)
    const frame = JSON.parse(d) as { cmd?: string; headers?: { req_id?: string } }
    // wecom 认证/心跳自动回执
    if (frame.cmd === 'aibot_subscribe' || frame.cmd === 'ping') {
      queueMicrotask(() =>
        this.emit(
          'message',
          Buffer.from(JSON.stringify({ headers: { req_id: frame.headers?.req_id }, errcode: 0 })),
        ),
      )
    }
  }
  ping(): void {}
  close(): void {
    this.closed = true
  }
  off(event: string, fn: (...args: unknown[]) => void): this {
    return super.off(event, fn as never)
  }
  removeAllListeners(event?: string): this {
    return super.removeAllListeners(event)
  }
  feed(frame: unknown): void {
    this.emit('message', Buffer.from(JSON.stringify(frame)))
  }
}

function makeDingtalkFetch() {
  return async (url: string): Promise<Response> => {
    let body: unknown = {}
    if (String(url).endsWith('/v1.0/oauth2/accessToken')) body = { accessToken: 'tok', expireIn: 7200 }
    if (String(url).endsWith('/v1.0/gateway/connections/open'))
      body = { endpoint: 'wss://gw.test/connect', ticket: 't-1' }
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as unknown as Response
  }
}

function dingtalkFrame(messageId: string, msgId: string, text: string, staff = 'staff-1'): unknown {
  return {
    type: 'CALLBACK',
    headers: { topic: '/v1.0/im/bot/messages/get', messageId, contentType: 'application/json' },
    data: JSON.stringify({
      msgtype: 'text',
      msgId,
      conversationType: '1',
      conversationId: 'cid-1',
      // 单聊 chatId = senderStaffId(parsing 口径),不同发送者才占独立排队位
      senderStaffId: staff,
      senderNick: '张老师',
      sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=s1',
      text: { content: text },
    }),
  }
}

function wecomFrame(reqId: string, msgid: string): unknown {
  return {
    cmd: 'aibot_msg_callback',
    headers: { req_id: reqId },
    body: {
      msgid,
      chattype: 'single',
      from: { userid: 'user-1' },
      msgtype: 'text',
      text: { content: '你好' },
    },
  }
}

function feishuEvent(messageId: string) {
  return {
    message: {
      message_id: messageId,
      chat_id: 'oc-1',
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text: '你好' }),
    },
    sender: { sender_id: { open_id: 'ou-1' }, sender_type: 'user' },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  qqDispatch = null
  dingtalkSockets = []
  wecomSockets = []
  mocks.onBatch.mockImplementation(() => new Promise(() => {})) // 批挂起 → 队列占满
  mocks.onPlaceholder.mockResolvedValue(null)
  mocks.gatewayConnect.mockImplementation(async function (this: EventEmitter) {
    this.emit('status', 'connected')
  })
})
afterEach(async () => {
  await qqBotService.stop().catch(() => {})
  await dingtalkBotService.stop({ userInitiated: false }).catch(() => {})
  await wecomBotService.stop({ userInitiated: false }).catch(() => {})
  vi.useRealTimers()
})

describe('feishu — 队列满丢弃须撤销去重', () => {
  it('丢弃后同 message_id 重投可再处理(再回繁忙)', async () => {
    const queue = new ChatMessageQueue({
      onPlaceholder: mocks.onPlaceholder,
      onBatch: mocks.onBatch,
      onDrop: mocks.onDrop,
    } as never)
    const handler = createMessageReceiveHandler({
      dedup: new MessageDedupCache(),
      messageQueue: queue,
      getSdkClient: () => ({}) as never,
    })
    // 16 条占满(filler 各占一个排队位),victim 第 17 条被丢弃
    for (let i = 0; i < 16; i++) handler(feishuEvent(`f${i}`) as never)
    await vi.advanceTimersByTimeAsync(2100)
    handler(feishuEvent('victim') as never)
    await vi.advanceTimersByTimeAsync(100)
    expect(mocks.sendReply).toHaveBeenCalledTimes(1)
    // 重投同 id — 去重标记须已撤销,再次回繁忙而非静默跳过
    handler(feishuEvent('victim') as never)
    await vi.advanceTimersByTimeAsync(100)
    expect(mocks.sendReply.mock.calls.filter((c) => c[1] === 'victim').length).toBeGreaterThanOrEqual(2)
  })
})

describe('qq — 队列满丢弃须撤销去重', () => {
  it('丢弃后同 id 重投再回繁忙', async () => {
    await qqBotService.start('10086', 'secret', null)
    const c2c = (id: string, openid: string) => ({
      id,
      content: 'm',
      author: { user_openid: openid },
    })
    for (let i = 0; i < 16; i++) qqDispatch?.('C2C_MESSAGE_CREATE', c2c(`f${i}`, `u${i}`))
    await vi.advanceTimersByTimeAsync(2100)
    qqDispatch?.('C2C_MESSAGE_CREATE', c2c('victim', 'uv'))
    await vi.advanceTimersByTimeAsync(100)
    const busy = () =>
      mocks.qqReplyText.mock.calls.filter(
        (c) => (c[0] as { openid?: string }).openid === 'uv' && String(c[1]).includes('繁忙'),
      ).length
    expect(busy()).toBe(1)
    qqDispatch?.('C2C_MESSAGE_CREATE', c2c('victim', 'uv'))
    await vi.advanceTimersByTimeAsync(100)
    expect(busy()).toBeGreaterThanOrEqual(2)
  })
})

describe('dingtalk — 队列满丢弃须撤销双层去重', () => {
  it('丢弃后平台重发(新协议 id 同 msgId)再回繁忙', async () => {
    await dingtalkBotService.start('client-1', 'secret-1', null, {
      fetchImpl: makeDingtalkFetch() as never,
      wsFactory: (url) => {
        const ws = new FakeWs(url)
        dingtalkSockets.push(ws)
        queueMicrotask(() => ws.emit('open'))
        return ws
      },
    })
    const ws = dingtalkSockets[0]
    const svc = dingtalkBotService as unknown as {
      client: { handleFrame?: unknown }
      dedup: MessageDedupCache
      msgIdDedup: MessageDedupCache
      handleIncoming: (data: string, protocolMessageId: string, allowGroups: boolean) => void
    }
    // 每条 filler 独立发送者(单聊按 senderStaffId 归并,同人会合成一批占不到位)
    for (let i = 0; i < 16; i++) {
      const f = dingtalkFrame(`proto-f${i}`, `biz-f${i}`, 'm', `staff-f${i}`) as { data: string }
      svc.handleIncoming(f.data, `proto-f${i}`, true)
    }
    await vi.advanceTimersByTimeAsync(2100)
    const victim = dingtalkFrame('proto-v1', 'biz-victim', '重要', 'staff-victim') as { data: string }
    svc.handleIncoming(victim.data, 'proto-v1', true)
    await vi.advanceTimersByTimeAsync(100)
    expect(mocks.onPlaceholder).toHaveBeenCalledTimes(16)
    expect(svc.msgIdDedup.has('biz-victim')).toBe(false)
    // 平台重发: headers.messageId 换新值,data.msgId 不变 — 须再处理(仍满再回繁忙)
    svc.handleIncoming(victim.data, 'proto-v2', true)
    await vi.advanceTimersByTimeAsync(100)
    expect(svc.dedup.has('proto-v2')).toBe(false)
    void ws
  })
})

describe('wecom — 队列满丢弃须撤销去重', () => {
  it('丢弃后同 msgid 重投再回繁忙', async () => {
    await wecomBotService.start('bot-1', 'ws-secret', null, {
      wsFactory: (url) => {
        const ws = new FakeWs(url)
        wecomSockets.push(ws)
        queueMicrotask(() => ws.emit('open'))
        return ws
      },
    })
    const ws = wecomSockets[0]
    for (let i = 0; i < 16; i++) ws.feed(wecomFrame(`r-f${i}`, `f${i}`))
    await vi.advanceTimersByTimeAsync(2100)
    ws.feed(wecomFrame('r-v1', 'victim'))
    await vi.advanceTimersByTimeAsync(100)
    const busyFrames = () =>
      ws.sent.filter((s) => s.includes('繁忙')).length
    expect(busyFrames()).toBe(1)
    ws.feed(wecomFrame('r-v2', 'victim'))
    await vi.advanceTimersByTimeAsync(100)
    expect(busyFrames()).toBeGreaterThanOrEqual(2)
  })
})