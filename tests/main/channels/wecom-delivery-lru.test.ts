// =============================================================
// batch 30 — 企微投递缓存须真 LRU(get 刷新热度)
// 原 deliveries 按插入序 FIFO 逐出(注释称 LRU 但 get 不重插):
// >256 条消息且批仍在途时,早插入但仍待回复的 msgId 被逐出 →
// createSession/sendText 抛"投递信息已失效",长任务回复失败。
// 契约: get 命中刷新热度,逐出最久未用而非最久插入。
// =============================================================

import { fileTmpDir } from '../helpers/temp-dir'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ runAgentStreaming: vi.fn() }))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => `${fileTmpDir()}\\ea-wecom-lru-test`), isPackaged: false },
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
  createCommandContext: vi.fn(() => ({}) as unknown as Record<string, unknown>),
}))
vi.mock('../../../src/main/services/channels/runtime/attachment-store', () => ({
  writeAttachmentBytes: vi.fn(async () => ({ ok: true, saved: { name: 'f', path: 'p', bytes: 1 } })),
  cleanExpiredFiles: vi.fn(async () => {}),
  formatBytes: (n: number) => `${n}B`,
}))

import { wecomBotService } from '../../../src/main/services/channels/adapters/wecom/connection'
import type { WsLike } from '../../../src/main/services/channels/adapters/dingtalk/stream-client'

class FakeWs extends EventEmitter implements WsLike {
  sent: string[] = []
  constructor(public url: string) {
    super()
  }
  send(data: string): void {
    this.sent.push(data)
    const frame = JSON.parse(data) as { cmd?: string; headers?: { req_id?: string } }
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
  close(): void {}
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

function textFrame(reqId: string, msgid: string): unknown {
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

describe('WecomBotService — 投递缓存 LRU', () => {
  let sockets: FakeWs[]
  beforeEach(() => {
    vi.useFakeTimers()
    sockets = []
    mocks.runAgentStreaming.mockReset()
    // 挂起不返回,使所有批仍在途(不消费 deliveries)
    mocks.runAgentStreaming.mockImplementation(() => new Promise(() => {}))
  })
  afterEach(async () => {
    await wecomBotService.stop({ userInitiated: false }).catch(() => {})
    vi.useRealTimers()
  })

  async function startEngine(): Promise<void> {
    await wecomBotService.start('bot-1', 'ws-secret', null, {
      wsFactory: (url) => {
        const ws = new FakeWs(url)
        sockets.push(ws)
        queueMicrotask(() => ws.emit('open'))
        return ws
      },
    })
  }

  it('get 刷新热度: 早插入但近期访问的投递不被逐出', async () => {
    await startEngine()
    const svc = wecomBotService as unknown as {
      deliveries: Map<string, unknown>
      rememberDelivery: (id: string, d: unknown) => void
      getDelivery: (id: string) => unknown
    }
    // 隔离单例残留状态
    svc.deliveries.clear()
    // 插入 msg-A(最旧)、msg-B
    svc.rememberDelivery('msg-A', { reqId: 'rA', attachments: [] })
    svc.rememberDelivery('msg-B', { reqId: 'rB', attachments: [] })
    // 访问 msg-A → LRU 刷新其热度到 msg-B 之后(顺序变 [B, A])
    const got = svc.getDelivery('msg-A')
    expect(got).toBeTruthy()
    expect([...svc.deliveries.keys()]).toEqual(['msg-B', 'msg-A'])
    // 再插入 255 条新投递:总插入 257 > 容量 256,逐出 1 条。
    // LRU 顺序 [B, A, …] → 逐最久未用的 msg-B,保留近期访问的 msg-A;
    // FIFO 顺序 [A, B, …] → 会逐 msg-A(缺陷)。
    for (let i = 1; i <= 255; i++) {
      svc.rememberDelivery(`msg-${i}`, { reqId: `r${i}`, attachments: [] })
    }
    // msg-A 因近期访问应保留;msg-B 最久未用被逐出
    expect(svc.deliveries.has('msg-A')).toBe(true)
    expect(svc.deliveries.has('msg-B')).toBe(false)
    expect(svc.deliveries.size).toBeLessThanOrEqual(256)
  })
})