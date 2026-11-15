// =============================================================
// batch 29 — createSession 须清理旧会话排队消息与在途流
// 原 createSession 仅 sessionViewReset,不清 queuedInputs/不 abort 在途流
// (switchSession 有)。时序: A 流式中排队消息→点新建 B→A 的 idle 把
// isStreaming 置 false→ChatPage 队列 effect 把 A 的排队消息发进 B 并落库。
// 契约: 新建会话清空 queuedInputs、终止在途流(abort+复位流态)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockSaveMessage = vi.fn().mockResolvedValue({ success: true, id: 1 })
const mockAbort = vi.fn()

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    chat: {
      saveMessage: mockSaveMessage,
      renameSession: vi.fn(),
      deleteSession: vi.fn(),
      listSessions: vi.fn().mockResolvedValue({ success: true, sessions: [] }),
      loadMessages: vi.fn().mockResolvedValue({ success: true, messages: [] }),
    },
    agent: { abort: mockAbort },
    settings: { get: vi.fn().mockResolvedValue({}), set: vi.fn() },
    ai: { listModels: vi.fn().mockResolvedValue([]), setApiKey: vi.fn() },
  }),
}))
vi.mock('../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { flushStreamDeltas } from '../../../src/renderer/stores/chat/delta-batch'
import { useChatStore } from '../../../src/renderer/stores/chat/store'

beforeEach(() => {
  vi.clearAllMocks()
  flushStreamDeltas()
  useChatStore.setState({
    messages: [],
    isStreaming: true,
    isThinking: true,
    streamingAgentId: 'ag1',
    streamSessionId: 's1',
    sessionId: 's1',
    historyLoaded: true,
    sessions: [{ id: 's1', title: '会话一', createdAt: 0, updatedAt: 0 }],
    selectedAgentId: 'ag1',
    queuedInputs: ['旧会话排队消息'],
    lastUsage: null,
    lastCost: 0,
  } as never)
})

describe('createSession — 清理旧会话残留', () => {
  it('新建会话清空 queuedInputs(旧排队消息不串入新会话)', () => {
    useChatStore.getState().createSession()
    expect(useChatStore.getState().queuedInputs).toEqual([])
  })

  it('新建会话终止在途流: abort 旧 agent + 复位流态', () => {
    useChatStore.getState().createSession()
    expect(mockAbort).toHaveBeenCalledWith('ag1')
    expect(useChatStore.getState().isStreaming).toBe(false)
    expect(useChatStore.getState().isThinking).toBe(false)
    expect(useChatStore.getState().streamingAgentId).toBeNull()
  })
})