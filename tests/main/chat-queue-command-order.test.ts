// =============================================================
// chat-queue — 连续斜杠命令必须按提交序入链
//
// 缺陷: 命令路径走 flushBuffer(st).then(startBatch)。连发 /a、/b 时
// /a 的冲刷要 await 占位会话(百毫秒级),/b 的缓冲已空立即返回 →
// /b 先入串行链,命令倒序执行(/plan 先于 /goal 之类语义颠倒)。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp'), isPackaged: false },
  powerMonitor: { on: vi.fn(), removeListener: vi.fn() },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import {
  ChatMessageQueue,
  type QueueItem,
} from '../../src/main/services/channels/runtime/chat-queue'

function makeItem(chatId: string, text: string): QueueItem {
  return {
    parsed: { text, messageId: `om_${chatId}_${text}`, chatId, chatType: 'p2p', attachments: [] },
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('chat-queue — 命令提交序', () => {
  it('连发两条命令按提交序执行(占位慢也不倒序)', async () => {
    const order: string[] = []
    let releasePlaceholder!: () => void
    const gate = new Promise<void>((r) => {
      releasePlaceholder = r
    })
    const q = new ChatMessageQueue({
      // 占位创建挂起: 模拟 CardKit 百毫秒级延迟
      onPlaceholder: async () => {
        await gate
        return null
      },
      onBatch: async (b) => {
        order.push(b.items[0].parsed.text)
      },
      onDrop: async () => {},
    })
    q.submit(makeItem('c1', '先处理这个'))
    q.submit(makeItem('c1', '/goal'))
    q.submit(makeItem('c1', '/plan'))
    // 放行占位后,三个批都必须已按提交序入链
    releasePlaceholder()
    await vi.advanceTimersByTimeAsync(10)
    expect(order).toEqual(['先处理这个', '/goal', '/plan'])
  })

  it('无缓冲时连发命令同样保序', async () => {
    const order: string[] = []
    const q = new ChatMessageQueue({
      onPlaceholder: async () => null,
      onBatch: async (b) => {
        order.push(b.items[0].parsed.text)
      },
      onDrop: async () => {},
    })
    q.submit(makeItem('c1', '/goal'))
    q.submit(makeItem('c1', '/plan'))
    q.submit(makeItem('c1', '/export'))
    await vi.advanceTimersByTimeAsync(10)
    expect(order).toEqual(['/goal', '/plan', '/export'])
  })

  it('命令后普通消息仍按序(命令冲刷不吃掉后续缓冲)', async () => {
    const order: string[] = []
    const q = new ChatMessageQueue({
      onPlaceholder: async () => null,
      onBatch: async (b) => {
        order.push(b.items.map((i) => i.parsed.text).join('|'))
      },
      onDrop: async () => {},
    })
    q.submit(makeItem('c1', '/goal'))
    q.submit(makeItem('c1', '补充说明'))
    await vi.advanceTimersByTimeAsync(2500)
    expect(order).toEqual(['/goal', '补充说明'])
  })
})