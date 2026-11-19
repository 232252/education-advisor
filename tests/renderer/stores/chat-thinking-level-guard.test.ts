// batch 129 — initFromSettings 的 thinkingLevel 恢复无手选守卫
// userPicked 守卫只包模型 set;await 期间用户 setThinkingLevel('off') 后,
// 迟到 settings 的 thinkingLevel:'high' 无条件覆盖。模型有守卫档位没有。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockSettingsGet = vi.fn()

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    chat: {
      saveMessage: vi.fn(),
      loadMessages: vi.fn(),
      deleteSession: vi.fn(),
      listSessions: vi.fn().mockResolvedValue({ success: true, sessions: [] }),
      renameSession: vi.fn(),
    },
    agent: { abort: vi.fn() },
    settings: { get: mockSettingsGet, set: vi.fn() },
    ai: { listModels: vi.fn().mockResolvedValue([]), setApiKey: vi.fn() },
  }),
}))
vi.mock('../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useChatStore } from '../../../src/renderer/stores/chat/store'

const store = () => useChatStore.getState()

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  useChatStore.setState({
    currentModel: '',
    currentProvider: '',
    thinkingLevel: 'off',
    _thinkingLevelPicked: false,
  } as never)
})

describe('initFromSettings — thinkingLevel 手选守卫', () => {
  it('await 期间用户手选档位 → 迟到设置不覆盖(缺陷形态: 被 high 覆盖)', async () => {
    const gate = deferred<{ models: Record<string, unknown>; chat: { thinkingLevel: string } }>()
    mockSettingsGet.mockReturnValue(gate.promise)
    const initing = store().initFromSettings()
    // 启动窗口内用户手选 off
    store().setThinkingLevel('off')
    gate.resolve({ models: {}, chat: { thinkingLevel: 'high' } })
    await initing
    expect(store().thinkingLevel).toBe('off')
  })

  it('用户未手选时正常恢复设置档位(回归锚)', async () => {
    mockSettingsGet.mockResolvedValue({ models: {}, chat: { thinkingLevel: 'high' } })
    await store().initFromSettings()
    expect(store().thinkingLevel).toBe('high')
  })

  it('设置无档位不改状态(回归锚)', async () => {
    mockSettingsGet.mockResolvedValue({ models: {}, chat: {} })
    await store().initFromSettings()
    expect(store().thinkingLevel).toBe('off')
  })
})