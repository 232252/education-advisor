// =============================================================
// batch 201 — 微信「正在输入」状态(WeixinTypingManager,合并带入)
//
// 缺陷形态:
//   1) 只在 ReplySession 收尾时停。斜杠命令回复、会话建不出来时的兜底发送等
//      走的是 pipeline 的 sendText 路径 —— 永远没人停,5 秒一次的 sendTyping
//      对该用户常驻(直到同用户下一条消息把它替换,或渠道断开)。
//   2) start() 是异步的:getconfig 在途时渠道 stop()/disconnect()(内部 clear()),
//      迟到的续体照样起刷新循环 —— 在已断开的连接上继续发请求(关停与在途
//      启动交叉,batch178/179/181 同型)。
//   3) ticket 缓存是无上限 Map;刷新循环没有最长时限。
//
// 契约:
//   - sendText 路径发送完毕后 typing 必须停;
//   - clear() 之后在途的 start 不再起循环;
//   - ticket 缓存走 LruMap 有上限;单次 typing 有最长持续时长;
//   - 正常行为不变:取到 ticket 立即发一次、每 5s 刷新、stop 发一次 cancel。
// =============================================================

import { fileTmpDir } from '../helpers/temp-dir'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  sendTyping: vi.fn(),
  sendText: vi.fn(),
  getUpdates: vi.fn(),
  pipelineDeps: null as null | Record<string, (...args: unknown[]) => unknown>,
  queueSubmit: vi.fn(() => true),
}))

vi.mock('electron', () => ({
  app: { getPath: vi.fn((n: string) => join(fileTmpDir(), 'wx-typing', n)), isPackaged: false },
}))
vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
vi.mock('../../../src/main/services/channels/adapters/weixin/ilink-client', () => ({
  ILinkClient: class {
    getConfig = mocks.getConfig
    sendTyping = mocks.sendTyping
    sendText = mocks.sendText
    getUpdates = mocks.getUpdates
  },
}))
vi.mock('../../../src/main/services/channels/bridge/pipeline', () => ({
  createChannelPipeline: (deps: Record<string, unknown>) => {
    mocks.pipelineDeps = deps
    return { queue: { submit: mocks.queueSubmit, pendingCount: 0, cancelAll: async () => {} } }
  },
}))
vi.mock('../../../src/main/services/channels/bridge/agent-runner', () => ({
  runAgentStreaming: vi.fn(),
}))
vi.mock('../../../src/main/services/channels/bridge/command-context', () => ({
  createCommandContext: () => ({}),
}))

import {
  TYPING_MAX_DURATION_MS,
  TYPING_REFRESH_MS,
  TYPING_TICKET_CACHE_MAX,
  WeixinTypingManager,
} from '../../../src/main/services/channels/adapters/weixin/typing'

type Ticket = { ret: number; typing_ticket?: string }

/** 假客户端:hold=true 时 getconfig 挂起,直到测试调用 release() */
function makeClient(opts: { ticket?: string | null; hold?: boolean } = {}) {
  let release: ((v: Ticket) => void) | null = null
  const ticketResponse: Ticket = {
    ret: 0,
    typing_ticket: opts.ticket === null ? '' : (opts.ticket ?? 'tk-1'),
  }
  const client = {
    getConfig: vi.fn(
      () =>
        new Promise<Ticket>((resolve) => {
          if (opts.hold) release = resolve
          else resolve(ticketResponse)
        }),
    ),
    sendTyping: vi.fn(async () => ({ ret: 0 })),
  }
  return { client, release: () => release?.(ticketResponse) }
}

describe('WeixinTypingManager', () => {
  let manager: WeixinTypingManager
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.sendTyping.mockClear()
    manager = new WeixinTypingManager()
  })
  afterEach(() => {
    manager.clear()
    vi.useRealTimers()
  })

  const refreshes = (client: { sendTyping: ReturnType<typeof vi.fn> }) =>
    client.sendTyping.mock.calls.filter((c) => c[2] === 1).length
  const cancels = (client: { sendTyping: ReturnType<typeof vi.fn> }) =>
    client.sendTyping.mock.calls.filter((c) => c[2] === 2).length

  it('正常行为(回归锚): 取到 ticket 立即发一次,每 5s 刷新,stop 发一次 cancel', async () => {
    const { client } = makeClient()
    const stop = await manager.start(client as never, 'u1', 'ctx')
    expect(refreshes(client)).toBe(1)
    expect(client.sendTyping.mock.calls[0]).toEqual(['u1', 'tk-1', 1])
    await vi.advanceTimersByTimeAsync(TYPING_REFRESH_MS * 2)
    expect(refreshes(client)).toBe(3)
    stop()
    stop() // 幂等
    expect(cancels(client)).toBe(1)
    await vi.advanceTimersByTimeAsync(TYPING_REFRESH_MS * 3)
    expect(refreshes(client)).toBe(3)
  })

  it('getconfig 没拿到 ticket → 不发 typing,返回 no-op(回归锚)', async () => {
    const { client } = makeClient({ ticket: null })
    const stop = await manager.start(client as never, 'u1', 'ctx')
    stop()
    await vi.advanceTimersByTimeAsync(TYPING_REFRESH_MS * 2)
    expect(client.sendTyping).not.toHaveBeenCalled()
  })

  it('clear() 之后,在途的 getconfig 迟到不再起刷新循环', async () => {
    const { client, release } = makeClient({ hold: true })
    const pending = manager.start(client as never, 'u1', 'ctx')
    manager.clear() // 渠道 stop()/disconnect()
    release()
    await pending
    await vi.advanceTimersByTimeAsync(TYPING_REFRESH_MS * 3)
    expect(client.sendTyping, '已 clear 后不得再发 typing').not.toHaveBeenCalled()
  })

  it('同一用户再次 start 会替换旧循环,不叠加', async () => {
    const { client } = makeClient()
    await manager.start(client as never, 'u1', 'ctx')
    await manager.start(client as never, 'u1', 'ctx')
    await vi.advanceTimersByTimeAsync(TYPING_REFRESH_MS)
    // 两次 start 各立即发一次 + 5s 后只有新循环的一拍
    expect(refreshes(client)).toBe(3)
  })

  it('单次 typing 有最长持续时长: 回复会话若没有收尾也不会常驻', async () => {
    const { client } = makeClient()
    await manager.start(client as never, 'u1', 'ctx')
    await vi.advanceTimersByTimeAsync(TYPING_MAX_DURATION_MS + TYPING_REFRESH_MS * 3)
    const after = refreshes(client)
    await vi.advanceTimersByTimeAsync(TYPING_REFRESH_MS * 5)
    expect(refreshes(client), '到时后不再刷新').toBe(after)
    expect(vi.getTimerCount(), '到时后不残留定时器').toBe(0)
  })

  it('ticket 缓存有上限(LRU): 大量不同用户不会让缓存只增不减', async () => {
    const { client } = makeClient()
    for (let i = 0; i < TYPING_TICKET_CACHE_MAX + 200; i++) {
      await manager.start(client as never, `u${i}`, 'ctx')
      manager.stopForUser(`u${i}`, false)
    }
    expect(manager.ticketCacheSize).toBe(TYPING_TICKET_CACHE_MAX)
    const calls = client.getConfig.mock.calls.length
    // 最近用过的用户再次 start 命中缓存,不再 getconfig
    await manager.start(client as never, `u${TYPING_TICKET_CACHE_MAX + 199}`, 'ctx')
    expect(client.getConfig.mock.calls.length).toBe(calls)
  })
})

describe('weixinBotService — 走 sendText 的回复路径结束后停 typing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.getConfig.mockReset().mockResolvedValue({ ret: 0, typing_ticket: 'tk-1' })
    mocks.sendTyping.mockReset().mockResolvedValue({ ret: 0 })
    mocks.sendText.mockReset().mockResolvedValue({ ret: 0 })
    mocks.queueSubmit.mockReset().mockReturnValue(true)
  })
  afterEach(async () => {
    const { weixinBotService } = await import(
      '../../../src/main/services/channels/adapters/weixin/connection'
    )
    await weixinBotService.stop()
    vi.useRealTimers()
  })

  it('命令回复/兜底发送(sendText)完成后发送 cancel,之后不再刷新', async () => {
    const { weixinBotService } = await import(
      '../../../src/main/services/channels/adapters/weixin/connection'
    )
    mocks.getUpdates.mockResolvedValueOnce({
      msgs: [
        {
          message_type: 1,
          from_user_id: 'u1@wx',
          context_token: 'ctx',
          msg_id: 'm1',
          item_list: [{ type: 1, text_item: { text: '/help' } }],
        },
      ],
      get_updates_buf: 'cur-1',
      ret: 0,
    })
    mocks.getUpdates.mockImplementation(() => new Promise(() => {}))
    await weixinBotService.start('tok', null)
    await vi.advanceTimersByTimeAsync(0)
    // 入站即开始 typing
    await vi.waitFor(() => expect(mocks.sendTyping).toHaveBeenCalled())
    expect(mocks.sendTyping.mock.calls.at(-1)).toEqual(['u1@wx', 'tk-1', 1])

    const sendText = mocks.pipelineDeps?.sendText as (id: string, text: string) => Promise<void>
    expect(sendText).toBeTypeOf('function')
    await sendText('m1', '可用命令:/help /status')
    expect(mocks.sendText).toHaveBeenCalledWith('u1@wx', '可用命令:/help /status', 'ctx')
    expect(mocks.sendTyping.mock.calls.at(-1), '应发 cancel').toEqual(['u1@wx', 'tk-1', 2])
    const refreshCount = mocks.sendTyping.mock.calls.filter((c) => c[2] === 1).length
    await vi.advanceTimersByTimeAsync(TYPING_REFRESH_MS * 3)
    expect(mocks.sendTyping.mock.calls.filter((c) => c[2] === 1).length).toBe(refreshCount)
  })
})
