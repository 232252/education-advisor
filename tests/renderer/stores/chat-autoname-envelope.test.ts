// =============================================================
// batch 38 — autoNameSession 重命名须查失败信封
// renameSession 返回 {success:false}(DB 未就绪,handleIpc 不 reject)
// 被 .catch 吞掉,本地标题已改、DB 未改,重启后标题回退。
// 契约: 重命名失败 → 回滚本地标题(保持与 DB 一致),不静默假成功。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  renameSession: vi.fn(),
  saveMessage: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    chat: {
      saveMessage: mocks.saveMessage,
      renameSession: mocks.renameSession,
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
  toast: { error: mocks.toastError, success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useChatStore } from '../../../src/renderer/stores/chat/store'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.saveMessage.mockResolvedValue({ success: true, id: 1 })
  useChatStore.setState({
    messages: [{ role: 'user', content: '帮我分析这次考试成绩', timestamp: 1 }],
    isStreaming: true,
    isThinking: false,
    streamingAgentId: 'ag1',
    streamSessionId: 's1',
    sessionId: 's1',
    historyLoaded: true,
    sessions: [{ id: 's1', title: '新对话 10:00:00', createdAt: 0, messageCount: 1 }],
    selectedAgentId: 'ag1',
    queuedInputs: [],
    lastUsage: null,
    lastCost: 0,
  } as never)
})

describe('autoNameSession — 重命名失败信封', () => {
  it('renameSession resolve {success:false} → 回滚本地标题(不假成功)', async () => {
    mocks.renameSession.mockResolvedValue({ success: false, error: 'db not ready' })
    useChatStore.getState().handleAgentEvent({ agentId: 'ag1', status: 'idle' } as never)
    await vi.waitFor(() => {
      const sess = useChatStore.getState().sessions.find((s) => s.id === 's1')
      // 失败回滚: 标题恢复默认(与 DB 一致),不保留本地派生标题
      expect(sess?.title).toBe('新对话 10:00:00')
    })
  })

  it('renameSession resolve {success:true} → 本地标题更新(回归锚)', async () => {
    mocks.renameSession.mockResolvedValue({ success: true })
    useChatStore.getState().handleAgentEvent({ agentId: 'ag1', status: 'idle' } as never)
    await vi.waitFor(() => {
      const sess = useChatStore.getState().sessions.find((s) => s.id === 's1')
      expect(sess?.title).toBe('帮我分析这次考试成绩')
    })
  })
})