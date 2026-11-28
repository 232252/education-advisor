// =============================================================
// batch 202 — 飞书入站合并缓冲(InboundDebouncer,合并自 feat/connection-center-more-channels)
//
// 缺陷形态:
//   1) stop() 直接 clear() 合并缓冲:窗口内已被 SDK ack、但还没进队列的消息被
//      **静默丢弃** —— 用户发了消息什么都没收到,而队列里已排队的消息会收到
//      「未处理」提示,两者口径不一致。
//   2) 合并窗口到点把消息冲进队列时,若队列已满,只回了「繁忙」却没有撤销去重
//      标记 —— 飞书至少一次投递,重投同 message_id 被「已见」跳过,消息丢失且
//      无补救(直接入队路径早在 batch96 修过,合并冲刷这条新路径漏了)。
//
// 契约:
//   - 停止时先把合并缓冲冲进队列,再走统一的队列收尾(用户收到「未处理」提示);
//   - 冲刷时被队列拒绝的消息:回「繁忙」+ 撤销去重标记(重投可再处理)。
// 时序:真实定时器(合并窗口几十毫秒),与 feishu-restart-stop-race 同口径。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  replyMock: vi.fn(),
  registeredHandles: null as Record<string, (data: unknown) => unknown> | null,
  dispatchMock: vi.fn(),
}))

vi.mock('@larksuiteoapi/node-sdk', () => ({
  WSClient: class {
    start = vi.fn(() => Promise.resolve())
    close = vi.fn()
    getConnectionStatus = vi.fn(() => ({ state: 'connected', reconnectAttempts: 0 }))
  },
  Client: class {
    im = { message: { reply: mocks.replyMock } }
  },
  EventDispatcher: class {
    register(handles: Record<string, (data: unknown) => unknown>) {
      mocks.registeredHandles = handles
      return this
    }
  },
  AppType: { SelfBuild: 1 },
  Domain: { Feishu: 'https://open.feishu.cn' },
  LoggerLevel: { warn: 2, debug: 0, info: 1, error: 3 },
}))
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp'), isPackaged: false },
  powerMonitor: { on: vi.fn(), removeListener: vi.fn() },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
vi.mock('../../src/main/services/agent-service', () => ({
  agentService: { listAgents: () => [], runAgent: vi.fn(), getHistory: () => [] },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: vi.fn() },
  getErrorMessage: vi.fn((r: { stderr?: string }) => r?.stderr ?? 'error'),
}))
vi.mock('../../src/main/services/channels/runtime/command/router', () => ({
  createDefaultRouter: () => ({ dispatch: mocks.dispatchMock }),
  CommandContext: {},
}))
vi.mock('../../src/main/services/channels/bridge/agent-runner', () => ({
  runAgentStreaming: vi.fn(),
}))

import { feishuBotService } from '../../src/main/services/channels/adapters/feishu/connection'

const VALID_APP_ID = `cli_${'a'.repeat(16)}`

/** 私聊文本事件;每个 messageId 一个独立会话(各自一个合并计时器) */
function p2pText(messageId: string, text: string, sender: string) {
  return {
    sender: { sender_id: { open_id: sender } },
    message: {
      message_id: messageId,
      chat_id: `oc_${messageId}`,
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text }),
    },
  }
}

/** 一次 reply 调用涉及的 message_id 与文本 */
function replies(): Array<{ id: string; text: string }> {
  return mocks.replyMock.mock.calls.map((c) => {
    const arg = c[0] as { path?: { message_id?: string }; data?: { content?: string } }
    let text = ''
    try {
      text = String(JSON.parse(arg.data?.content ?? '{}').text ?? '')
    } catch {
      text = ''
    }
    return { id: arg.path?.message_id ?? '', text }
  })
}

const BUSY = '繁忙'
/** 队列全局排队上限(runtime/chat-queue DEFAULT_MAX_PENDING) */
const QUEUE_CAP = 16

beforeEach(() => {
  mocks.registeredHandles = null
  mocks.replyMock.mockReset().mockResolvedValue({ code: 0, msg: 'ok' })
  mocks.dispatchMock.mockReset().mockResolvedValue('ok')
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve({ json: () => Promise.resolve({ code: 0, msg: 'ok' }) })),
  )
})

afterEach(async () => {
  await feishuBotService.stop()
  vi.unstubAllGlobals()
})

describe('飞书入站合并缓冲', () => {
  it('停止时窗口内的消息不静默丢: 先冲进队列再统一收尾,用户收到「未处理」提示', async () => {
    await feishuBotService.start(VALID_APP_ID, 'secret', null, 'feishu', {
      config: { debounceMs: 60_000 },
    })
    const handler = mocks.registeredHandles?.['im.message.receive_v1']
    expect(handler).toBeTypeOf('function')
    handler?.(p2pText('om_1', '第一条', 'ou_a'))
    handler?.(p2pText('om_2', '第二条', 'ou_b'))
    // 合并窗口内尚未入队:没有任何回复发出
    expect(mocks.replyMock).not.toHaveBeenCalled()

    await feishuBotService.stop()
    const sent = replies()
    for (const id of ['om_1', 'om_2']) {
      expect(
        sent.some((r) => r.id === id && r.text.includes('未处理')),
        `${id} 应收到「未处理」提示`,
      ).toBe(true)
    }
  })

  it('冲刷时队列已满: 被拒的消息回「繁忙」并撤销去重标记(重投可再处理)', async () => {
    await feishuBotService.start(VALID_APP_ID, 'secret', null, 'feishu', {
      config: { debounceMs: 60 },
    })
    const handler = mocks.registeredHandles?.['im.message.receive_v1']
    const total = QUEUE_CAP + 20
    const ids: string[] = []
    for (let i = 0; i < total; i++) {
      const id = `om_${String(i).padStart(3, '0')}`
      ids.push(id)
      handler?.(p2pText(id, `消息 ${i}`, `ou_${i}`))
    }
    // 等合并窗口到点冲刷,直到 20 条「繁忙」都发出
    await vi.waitFor(
      () => {
        expect(replies().filter((r) => r.text.includes(BUSY)).length).toBe(total - QUEUE_CAP)
      },
      { timeout: 3000 },
    )

    const dedup = (
      feishuBotService as unknown as { dedup: { has(id: string): boolean } }
    ).dedup
    const remembered = ids.filter((id) => dedup.has(id))
    const forgotten = ids.filter((id) => !dedup.has(id))
    expect(remembered.length, '入队的消息保留去重标记').toBe(QUEUE_CAP)
    expect(forgotten.length, '被拒的消息撤销去重标记').toBe(total - QUEUE_CAP)
    const busyIds = new Set(replies().filter((r) => r.text.includes(BUSY)).map((r) => r.id))
    for (const id of forgotten) expect(busyIds.has(id), `${id} 应回「繁忙」`).toBe(true)
  })
})
