// batch 141 — loadSessions 墓碑清理误用过滤后集合 → 已删会话二次快照复活
// dbIds 取自 aliveDb(已被墓碑过滤),故 if(!dbIds.has(id)) delete 对任何墓碑
// 恒真 — 首次合并即清光墓碑,无法区分"DB 已不含"与"被墓碑滤掉"。
// 删除 s2(DB 删除在途)→ 第一次陈旧快照过滤成功但墓碑被清 → 第二次陈旧
// 快照把 s2 合并回列表。契约: 清理循环查原始 dbSessions 的 id 集。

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

const snapshotWithS2 = {
  success: true,
  sessions: [
    { id: 's1', title: '会话一', createdAt: 0, messageCount: 1 },
    { id: 's2', title: '会话二', createdAt: 0, messageCount: 1 },
  ],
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

describe('loadSessions — 墓碑二次快照', () => {
  it('DB 删除在途时连续两次陈旧快照不得复活 s2(缺陷形态: 墓碑首清后二次复活)', async () => {
    // DB 删除挂起 — 快照仍含 s2(删除未持久化)
    const deleteGate = deferred<{ success: boolean }>()
    mocks.deleteSession.mockImplementationOnce(() => deleteGate.promise)
    mocks.listSessions.mockResolvedValue(snapshotWithS2)

    useChatStore.getState().deleteSession('s2')
    await vi.waitFor(() => expect(mocks.deleteSession).toHaveBeenCalledWith('s2'))
    expect(useChatStore.getState().sessions.some((s) => s.id === 's2')).toBe(false)

    // 第一次陈旧快照 — 墓碑过滤 s2
    await useChatStore.getState().loadSessions()
    expect(useChatStore.getState().sessions.some((s) => s.id === 's2')).toBe(false)

    // 第二次陈旧快照 — 墓碑若被首次清光则 s2 复活
    await useChatStore.getState().loadSessions()
    expect(useChatStore.getState().sessions.some((s) => s.id === 's2')).toBe(false)

    deleteGate.resolve({ success: true })
  })

  it('DB 删除生效后墓碑清理,后续快照不含已删会话(回归锚)', async () => {
    mocks.deleteSession.mockResolvedValue({ success: true })
    useChatStore.getState().deleteSession('s2')
    await vi.waitFor(() => expect(mocks.deleteSession).toHaveBeenCalledWith('s2'))
    // DB 已不含 s2 的干净快照
    mocks.listSessions.mockResolvedValue({
      success: true,
      sessions: [{ id: 's1', title: '会话一', createdAt: 0, messageCount: 1 }],
    })
    await useChatStore.getState().loadSessions()
    expect(useChatStore.getState().sessions.some((s) => s.id === 's2')).toBe(false)
    expect(useChatStore.getState().sessions.some((s) => s.id === 's1')).toBe(true)
  })
})