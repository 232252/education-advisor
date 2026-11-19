// batch 141 — chat-queue.submit 占位钩子同步 throw → pending 永久泄漏
// pending++ 后 hooks.onPlaceholder(...).catch 只兜 rejection;钩子同步 throw
// 时异常穿透 submit(调用方已 dedup.remember),bufferTimer 未设 pending 不减
// → 该消息永挂且队列容量被蚕食。createSharedListStore/useMultiLoader 同型。

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { ChatMessageQueue } from '../../../src/main/services/channels/runtime/chat-queue'

function makeItem(text: string) {
  return {
    parsed: {
      messageId: 'm-' + text,
      chatId: 'c1',
      chatType: 'p2p',
      text,
      attachments: [],
    },
  } as never
}

describe('chat-queue.submit — 占位钩子同步 throw', () => {
  it('同步 throw 不穿透 submit 且 pending 不泄漏(缺陷形态: 永挂蚕食容量)', () => {
    const onPlaceholder = vi.fn(() => {
      throw new Error('sync placeholder boom')
    })
    const queue = new ChatMessageQueue({
      onPlaceholder,
      onBatch: vi.fn(async () => {}),
      onDrop: vi.fn(async () => {}),
    } as never)
    expect(() => queue.submit(makeItem('你好'))).not.toThrow()
    // pending 应被收尾,不得永久泄漏 — 通过再次 submit 不被容量误判验证
    // (若 pending 泄漏,多次 submit 后 isFull 误真)
    for (let i = 0; i < 5; i++) {
      expect(queue.submit(makeItem('msg' + i))).toBe(true)
    }
  })

  it('异步 rejection 照常兜底(回归锚)', () => {
    const onPlaceholder = vi.fn().mockRejectedValue(new Error('async boom'))
    const queue = new ChatMessageQueue({
      onPlaceholder,
      onBatch: vi.fn(async () => {}),
      onDrop: vi.fn(async () => {}),
    } as never)
    expect(queue.submit(makeItem('你好'))).toBe(true)
  })

  it('正常占位照常(回归锚)', () => {
    const onPlaceholder = vi.fn().mockResolvedValue(null)
    const queue = new ChatMessageQueue({
      onPlaceholder,
      onBatch: vi.fn(async () => {}),
      onDrop: vi.fn(async () => {}),
    } as never)
    expect(queue.submit(makeItem('你好'))).toBe(true)
    expect(onPlaceholder).toHaveBeenCalledTimes(1)
  })
})