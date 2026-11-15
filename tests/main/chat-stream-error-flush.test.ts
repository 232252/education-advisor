// =============================================================
// batch 33 — 聊天流中途出错须 flush 缓冲再发 error
// catch 原不 flush deltaBatcher:尾部文本丢失,且 33ms 定时器在
// error 之后补发 text_delta(乱序幽灵增量)。
// 契约: 错误路径必须 flush 批缓冲(确定性 spy 断言,不受定时器时序干扰)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  chatStream: vi.fn(),
  sendToRenderer: vi.fn(),
  getSettings: vi.fn(() => ({ chat: { conversationLogging: false } })),
  isAutoAnonymizeEnabled: vi.fn(() => false),
  flushSpy: vi.fn(),
}))

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown> | unknown>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }),
    on: vi.fn(),
    removeHandler: vi.fn(),
  },
  app: { getPath: vi.fn(() => 'C:/tmp/chat-flush-test'), isPackaged: false },
}))
vi.mock('../../src/main/services/pi-ai-service', () => ({
  piAIService: { chatStream: mocks.chatStream },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: mocks.getSettings },
}))
vi.mock('../../src/main/services/agent/privacy-guard', () => ({
  isAutoAnonymizeEnabled: mocks.isAutoAnonymizeEnabled,
  PrivacyGuard: { create: vi.fn() },
}))
vi.mock('../../src/main/ipc/broadcast', () => ({
  sendToRenderer: mocks.sendToRenderer,
}))
vi.mock('../../src/main/utils/logger', () => ({
  logChat: vi.fn(),
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
// 包裹真实批处理器,spy flush 调用(错误路径必须 flush)
vi.mock('../../src/main/services/stream-batcher', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/services/stream-batcher')>()
  return {
    ...actual,
    createDeltaBatcher: (send: (s: string) => void, windowMs?: number) => {
      const b = actual.createDeltaBatcher(send, windowMs)
      return {
        push: b.push,
        flush: () => {
          mocks.flushSpy()
          b.flush()
        },
      }
    },
  }
})

import { registerAIChatHandlers } from '../../src/main/ipc/ai/chat-handlers'
import * as IPC from '@shared/ipc-channels'

beforeEach(() => {
  vi.clearAllMocks()
  handlers.clear()
  registerAIChatHandlers({} as never)
})

async function startChat(): Promise<void> {
  const fn = handlers.get(IPC.IPC_AI_CHAT)
  if (!fn) throw new Error('chat handler not registered')
  await fn({} as never, { providerId: 'p', modelId: 'm', messages: [] })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('AI 聊天流 — 错误路径缓冲 flush', () => {
  it('流中途出错: catch 路径 flush 批缓冲(防尾文本丢失+乱序幽灵增量)', async () => {
    // 迭代器:next 先 yield 一段(进批缓冲)再 reject;return 拒绝使错误抛进 catch
    let step = 0
    const iterable = {
      [Symbol.asyncIterator]() {
        return {
          next() {
            step++
            if (step === 1)
              return Promise.resolve({ value: { type: 'text_delta', delta: '部分回答' }, done: false })
            return Promise.reject(new Error('连接中断'))
          },
          return() {
            return Promise.reject(new Error('连接中断'))
          },
        }
      },
    }
    mocks.chatStream.mockReturnValue(iterable)
    await startChat()
    // 等 IIFE 跑到 catch
    for (let i = 0; i < 50 && mocks.flushSpy.mock.calls.length === 0; i++) {
      await sleep(2)
    }
    await sleep(10)
    // 错误路径必须调用 flush(原 catch 无 flush → 0 次)
    expect(mocks.flushSpy).toHaveBeenCalled()
    // 且 error 事件已送达
    const evs = mocks.sendToRenderer.mock.calls.map((c) => c[2] as { type: string })
    expect(evs.some((e) => e.type === 'error')).toBe(true)
  })
})