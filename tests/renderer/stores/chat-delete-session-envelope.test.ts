// =============================================================
// batch 37 — deleteSession 须查失败信封(假成功+会话复活)
// 先乐观移除会话,IPC 仅 .catch 告警;但主进程 DB 未就绪/异常时
// resolve {success:false}(handleIpc 包装,不 reject),catch 永不触发
// → 无提示无回滚,loadSessions 合并逻辑把 DB 残留会话合并回来("删了又复活")。
// 契约: deleteSession 返回 {success:false} 时须 toast 告警并回滚列表移除。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  deleteSession: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    chat: {
      saveMessage: vi.fn().mockResolvedValue({ success: true, id: 1 }),
      renameSession: vi.fn(),
      deleteSession: mocks.deleteSession,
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
  useChatStore.setState({
    messages: [],
    isStreaming: false,
    isThinking: false,
    streamingAgentId: null,
    streamSessionId: null,
    sessionId: 's1',
    historyLoaded: true,
    sessions: [
      { id: 's1', title: '会话一', createdAt: 0, messageCount: 0 },
      { id: 's2', title: '会话二', createdAt: 0, messageCount: 0 },
    ],
    selectedAgentId: null,
    queuedInputs: [],
    lastUsage: null,
    lastCost: 0,
  } as never)
})

describe('deleteSession — 失败信封', () => {
  it('IPC resolve {success:false} → toast 告警(不得静默假成功)', async () => {
    mocks.deleteSession.mockResolvedValue({ success: false, error: 'db not ready' })
    useChatStore.getState().deleteSession('s2')
    await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalled())
  })

  it('IPC resolve {success:false} → 回滚列表移除(会话不"删了又复活")', async () => {
    mocks.deleteSession.mockResolvedValue({ success: false, error: 'db not ready' })
    useChatStore.getState().deleteSession('s2')
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions.some((s) => s.id === 's2')).toBe(true)
    })
  })

  it('IPC resolve {success:true} → 正常移除不告警(回归锚)', async () => {
    mocks.deleteSession.mockResolvedValue({ success: true })
    useChatStore.getState().deleteSession('s2')
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions.some((s) => s.id === 's2')).toBe(false)
    })
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})