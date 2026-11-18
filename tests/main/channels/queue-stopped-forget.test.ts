// batch 125 — 队列 stopped 后 submit 假接收,dedup 已 remember 消息永久丢
// cancelAll 到关 WS 之间到达的消息:submit stopped 分支返回 true 但不入队,
// 调用方以为已接收不 forget,重投被去重跳过(batch96 丢弃须撤销同型漏网)。
// 契约: stopped 返回 false(未接收),调用方走既有 forget+繁忙分支。

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { createMessageReceiveHandler } from '../../../src/main/services/channels/adapters/feishu/event-handler'
import { ChatMessageQueue } from '../../../src/main/services/channels/runtime/chat-queue'
import { MessageDedupCache } from '../../../src/main/services/channels/runtime/dedup-cache'

vi.mock('../../../src/main/services/channels/adapters/feishu/reply', () => ({
  sendReply: vi.fn(async () => {}),
}))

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

describe('stopped 窗口 — 去重须撤销', () => {
  it('cancelAll 后 submit 返回 false(缺陷形态: 假接收 true)', async () => {
    const queue = new ChatMessageQueue({
      onPlaceholder: vi.fn(async () => null),
      onBatch: vi.fn(async () => {}),
      onDrop: vi.fn(async () => {}),
    } as never)
    await queue.cancelAll()
    const accepted = queue.submit({
      parsed: { messageId: 'm1', chatId: 'c1', chatType: 'p2p', text: '你好', attachments: [] },
    } as never)
    expect(accepted).toBe(false)
  })

  it('停止窗口到达的消息去重标记撤销,重投可再处理', async () => {
    const dedup = new MessageDedupCache()
    const queue = new ChatMessageQueue({
      onPlaceholder: vi.fn(async () => null),
      onBatch: vi.fn(async () => {}),
      onDrop: vi.fn(async () => {}),
    } as never)
    await queue.cancelAll()
    const handler = createMessageReceiveHandler({
      dedup,
      messageQueue: queue,
      getSdkClient: () => ({}) as never,
    })
    handler(feishuEvent('stop-window-msg') as never)
    expect(dedup.has('stop-window-msg')).toBe(false)
  })
})