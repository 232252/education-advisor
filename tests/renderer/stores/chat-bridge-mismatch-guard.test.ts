// =============================================================
// batch 30 — 桥接失配分支清理须校验 agentId
// 流启动后切会话(streamSessionId 留旧),另一 agent Y 的 idle 先到,
// 原失配分支不校验 agentId 即清 streamSessionId → 原流 X 晚到 running
// 通过守卫,在新会话新建气泡并落库(串台)。
// 契约: 仅当 idle/error 来自流主(streamingAgentId)才清守卫。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockSaveMessage = vi.fn().mockResolvedValue({ success: true, id: 1 })

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    chat: {
      saveMessage: mockSaveMessage,
      renameSession: vi.fn(),
      deleteSession: vi.fn(),
      listSessions: vi.fn().mockResolvedValue({ success: true, sessions: [] }),
      loadMessages: vi.fn().mockResolvedValue({ success: true, messages: [] }),
    },
    agent: { abort: vi.fn() },
    settings: { get: vi.fn().mockResolvedValue({}), set: vi.fn() },
    ai: { listModels: vi.fn().mockResolvedValue([]), setApiKey: vi.fn() },
  }),
}))
vi.mock('../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { flushStreamDeltas } from '../../../src/renderer/stores/chat/delta-batch'
import { useChatStore } from '../../../src/renderer/stores/chat/store'

const ev = (over: Record<string, unknown>) =>
  ({ agentId: 'X', status: 'running', source: 'ui', ...over }) as never

beforeEach(() => {
  vi.clearAllMocks()
  flushStreamDeltas()
  // 已切到 s2,但旧流(主 X)的 streamSessionId 仍指向 s1
  useChatStore.setState({
    messages: [],
    isStreaming: false,
    isThinking: false,
    sessionId: 's2',
    streamSessionId: 's1',
    streamingAgentId: 'X',
    selectedAgentId: 'X',
    historyLoaded: true,
    sessions: [
      { id: 's1', title: '旧', createdAt: 0, updatedAt: 0 },
      { id: 's2', title: '新', createdAt: 0, updatedAt: 0 },
    ],
    queuedInputs: [],
    lastUsage: null,
    lastCost: 0,
  } as never)
})

describe('handleAgentEvent — 失配分支 agentId 守卫', () => {
  it('其他 agent Y 的 idle 不清流守卫;原流 X 晚到 running 不写入新会话', () => {
    const store = useChatStore.getState()
    // 另一 agent Y(RunTab 运行)的 idle 先到
    store.handleAgentEvent(ev({ agentId: 'Y', status: 'idle' }))
    // 守卫必须保留(仍指向旧会话)
    expect(useChatStore.getState().streamSessionId).toBe('s1')
    // 原流 X 晚到 running → 仍被失配守卫拦截,不在 s2 新建气泡
    store.handleAgentEvent(ev({ agentId: 'X', status: 'running', output: '迟到的输出' }))
    expect(useChatStore.getState().messages).toHaveLength(0)
    expect(useChatStore.getState().isStreaming).toBe(false)
  })

  it('流主 X 自己的 idle 仍正常清守卫(不回归)', () => {
    useChatStore.getState().handleAgentEvent(ev({ agentId: 'X', status: 'idle' }))
    expect(useChatStore.getState().streamSessionId).toBeNull()
  })
})