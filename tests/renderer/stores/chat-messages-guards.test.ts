// =============================================================
// batch 38 — chat 消息 slice 两处防护
// 1) addMessage 落库 {success:false}(DB 未就绪,handleIpc 不 reject)
//    仅 .catch 永不触发 → 用户消息 UI 可见但刷新即失,无告警。
//    契约: 查信封失败 → warnSaveFailed 可见告警。
// 2) loadHistory 无 in-flight 守卫: 挂载加载在途时用户发消息,
//    旧快照返回后 set({messages:loaded}) 覆盖刚发的消息。
//    契约: 加载期间新增的消息不被旧快照抹掉。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  saveMessage: vi.fn(),
  loadMessages: vi.fn(),
  toastWarning: vi.fn(),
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
  toast: { error: vi.fn(), success: vi.fn(), warning: mocks.toastWarning, info: vi.fn() },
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

describe('addMessage — 落库失败信封', () => {
  it('saveMessage resolve {success:false} → 可见告警(不静默丢消息)', async () => {
    mocks.saveMessage.mockResolvedValue({ success: false, id: -1 })
    useChatStore.getState().addMessage({ role: 'user', content: '你好', timestamp: 1 })
    await vi.waitFor(() => expect(mocks.toastWarning).toHaveBeenCalled())
  })

  it('saveMessage resolve {success:true} → 不告警(回归锚)', async () => {
    mocks.saveMessage.mockResolvedValue({ success: true, id: 1 })
    useChatStore.getState().addMessage({ role: 'user', content: '你好', timestamp: 1 })
    await new Promise((r) => setTimeout(r, 20))
    expect(mocks.toastWarning).not.toHaveBeenCalled()
  })
})

describe('loadHistory — 在途加载不抹新消息', () => {
  it('加载期间用户发的消息不被旧快照覆盖', async () => {
    let resolveLoad: (v: unknown) => void = () => {}
    mocks.loadMessages.mockImplementationOnce(
      () => new Promise((r) => (resolveLoad = r)),
    )
    mocks.saveMessage.mockResolvedValue({ success: true, id: 1 })

    // 挂载加载在途(未 resolve)
    const loading = useChatStore.getState().loadHistory()
    // 加载期间用户发消息
    useChatStore.getState().addMessage({ role: 'user', content: '刚发的消息', timestamp: 2 })
    expect(useChatStore.getState().messages.some((m) => m.content === '刚发的消息')).toBe(true)

    // 旧快照返回一条旧消息(非空才走 set({messages:loaded}) 覆盖路径)
    resolveLoad({ success: true, messages: [{ role: 'user', content: '旧历史消息', timestamp: 0 }] })
    await loading

    // 刚发的消息不得被旧快照抹掉
    expect(useChatStore.getState().messages.some((m) => m.content === '刚发的消息')).toBe(true)
  })
})