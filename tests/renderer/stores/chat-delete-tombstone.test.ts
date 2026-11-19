// batch 135 — loadSessions 陈旧快照复活已删会话
// reqId 只防 loadSessions 互相覆盖,不防 delete:在途 listSessions 快照含 S
// → 用户删 S(本地+DB 成功)→ 快照返回,merged 把 S 合并回列表。
// 契约: 已删 id 墓碑集,合并时过滤。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  deleteSession: vi.fn(),
  listSessions: vi.fn(),
}))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    chat: {
      saveMessage: vi.fn().mockResolvedValue({ success: true, id: 1 }),
      renameSession: vi.fn(),
      deleteSession: mocks.deleteSession,
      listSessions: mocks.listSessions,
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

import { useChatStore } from '../../../src/renderer/stores/chat/store'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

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

describe('loadSessions — 已删会话墓碑', () => {
  it('在途快照含已删会话不得复活(缺陷形态: 合并回列表)', async () => {
    const gate = deferred<{ success: boolean; sessions: unknown[] }>()
    mocks.listSessions.mockImplementationOnce(() => gate.promise)
    mocks.deleteSession.mockResolvedValue({ success: true })

    const loading = useChatStore.getState().loadSessions()
    // 快照在途期间删除 s2(本地+DB 成功)
    useChatStore.getState().deleteSession('s2')
    await vi.waitFor(() => expect(mocks.deleteSession).toHaveBeenCalledWith('s2'))
    expect(useChatStore.getState().sessions.some((s) => s.id === 's2')).toBe(false)

    // 陈旧快照返回(仍含 s2)
    gate.resolve({
      success: true,
      sessions: [
        { id: 's1', title: '会话一', createdAt: 0, messageCount: 1 },
        { id: 's2', title: '会话二', createdAt: 0, messageCount: 1 },
      ],
    })
    await loading

    expect(useChatStore.getState().sessions.some((s) => s.id === 's2')).toBe(false)
    expect(useChatStore.getState().sessions.some((s) => s.id === 's1')).toBe(true)
  })

  it('删除失败回滚后 loadSessions 可恢复该会话(回归锚)', async () => {
    mocks.deleteSession.mockResolvedValue({ success: false, error: 'db not ready' })
    useChatStore.getState().deleteSession('s2')
    await vi.waitFor(() =>
      expect(useChatStore.getState().sessions.some((s) => s.id === 's2')).toBe(true),
    )
    mocks.listSessions.mockResolvedValue({
      success: true,
      sessions: [{ id: 's2', title: '会话二', createdAt: 0, messageCount: 1 }],
    })
    await useChatStore.getState().loadSessions()
    expect(useChatStore.getState().sessions.some((s) => s.id === 's2')).toBe(true)
  })

  it('正常加载不受墓碑影响(回归锚)', async () => {
    mocks.listSessions.mockResolvedValue({
      success: true,
      sessions: [
        { id: 's1', title: '会话一', createdAt: 0, messageCount: 1 },
        { id: 's3', title: '会话三', createdAt: 0, messageCount: 1 },
      ],
    })
    await useChatStore.getState().loadSessions()
    const ids = useChatStore.getState().sessions.map((s) => s.id)
    expect(ids).toContain('s1')
    expect(ids).toContain('s3')
  })
})