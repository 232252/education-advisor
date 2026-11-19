// batch 135 — loadHistory 同毫秒新消息被抹
// newer = current.filter(m => m.timestamp > maxLoadedTs) 严格大于;
// 加载在途用户发消息恰与快照末条同毫秒(Date.now() 分辨率内常见)→
// 新消息从 UI 消失(DB 仍在,刷新才回)。契约: >= 保留等值新消息。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  saveMessage: vi.fn(),
  loadMessages: vi.fn(),
}))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    chat: {
      saveMessage: mocks.saveMessage,
      renameSession: vi.fn(),
      deleteSession: vi.fn(),
      listSessions: vi.fn().mockResolvedValue({ success: true, sessions: [] }),
      loadMessages: mocks.loadMessages,
    },
    agent: { abort: vi.fn() },
    settings: { get: vi.fn().mockResolvedValue({}), set: vi.fn() },
    ai: { listModels: vi.fn().mockResolvedValue([]), setApiKey: vi.fn() },
  }),
}))
vi.mock('../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useChatStore } from '../../../src/renderer/stores/chat/store'

beforeEach(() => {
  vi.clearAllMocks()
  useChatStore.setState({
    messages: [],
    isStreaming: false,
    isThinking: false,
    streamingAgentId: null,
    streamSessionId: null,
    sessionId: 's1',
    historyLoaded: false,
    sessions: [{ id: 's1', title: '会话一', createdAt: 0, messageCount: 0 }],
    selectedAgentId: null,
    queuedInputs: [],
    lastUsage: null,
    lastCost: 0,
  } as never)
})

describe('loadHistory — 同毫秒边界', () => {
  it('在途新消息与快照末条同毫秒不得被抹(缺陷形态: 严格大于丢失)', async () => {
    let resolveLoad: (v: unknown) => void = () => {}
    mocks.loadMessages.mockImplementationOnce(() => new Promise((r) => (resolveLoad = r)))
    mocks.saveMessage.mockResolvedValue({ success: true, id: 1 })

    const loading = useChatStore.getState().loadHistory()
    // 加载期间用户发消息,恰与快照末条同毫秒 ts=5
    useChatStore.getState().addMessage({ role: 'user', content: '同毫秒新消息', timestamp: 5 })

    resolveLoad({
      success: true,
      messages: [{ role: 'user', content: '快照末条', timestamp: 5 }],
    })
    await loading

    expect(useChatStore.getState().messages.some((m) => m.content === '同毫秒新消息')).toBe(true)
  })

  it('晚于快照的新消息照常保留(回归锚)', async () => {
    let resolveLoad: (v: unknown) => void = () => {}
    mocks.loadMessages.mockImplementationOnce(() => new Promise((r) => (resolveLoad = r)))
    mocks.saveMessage.mockResolvedValue({ success: true, id: 1 })

    const loading = useChatStore.getState().loadHistory()
    useChatStore.getState().addMessage({ role: 'user', content: '晚到的消息', timestamp: 9 })
    resolveLoad({
      success: true,
      messages: [{ role: 'user', content: '旧历史', timestamp: 0 }],
    })
    await loading

    expect(useChatStore.getState().messages.some((m) => m.content === '晚到的消息')).toBe(true)
  })
})