// =============================================================
// ChatPage — 委托提示 (ADR 0023)
// 覆盖: 这个对话有委托时, 对话区里显示「哪些事不再逐次确认」与「收回」;
//       没有委托时对话页不多出任何东西; 紧凑布局下同样显示
// =============================================================

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const layout = vi.hoisted(() => ({ compact: false }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

const mocks = vi.hoisted(() => ({
  runManual: vi.fn(),
  abort: vi.fn(),
  listDelegations: vi.fn(),
  revokeDelegation: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    agent: { runManual: mocks.runManual, abort: mocks.abort },
    chat: {
      saveMessage: vi.fn(async () => ({ success: true })),
      renameSession: vi.fn(async () => ({ success: true })),
      deleteSession: vi.fn(async () => ({ success: true })),
      listSessions: vi.fn(async () => ({ success: true, sessions: [] })),
      loadMessages: vi.fn(async () => ({ success: true, messages: [] })),
    },
    settings: { get: vi.fn(async () => ({})), set: vi.fn() },
    ai: { listModels: vi.fn(async () => []), setApiKey: vi.fn(), listProviders: vi.fn(async () => []) },
    teacherConfirm: {
      listDelegations: mocks.listDelegations,
      revokeDelegation: mocks.revokeDelegation,
    },
  }),
  errText: (e: unknown) => String(e),
}))

vi.mock('../../../../src/renderer/lib/dialog', () => ({
  pickFile: vi.fn(),
  saveAs: vi.fn(),
}))

vi.mock('../../../../src/renderer/stores/toastStore', async () => (await import('../../helpers/mock-toast')).mockToastStore)

vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (key: string, fallback?: string) => fallback ?? key, lang: 'zh' }),
  tr: (_key: string, _vars: Record<string, string>, fallback?: string) => fallback ?? _key,
  t: (key: string, fallback?: string) => fallback ?? key,
  setLang: vi.fn(() => Promise.resolve()),
}))

import { useAgentStore } from '../../../../src/renderer/stores/agent/store'
import { useChatStore } from '../../../../src/renderer/stores/chat/store'
import { ChatPage } from '../../../../src/renderer/pages/Chat/ChatPage'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listDelegations.mockResolvedValue({ success: true, kinds: [] })
  mocks.revokeDelegation.mockResolvedValue({ success: true, data: 1 })
  useAgentStore.setState({ agents: [{ id: 'ag1', name: '参谋', enabled: true }] } as never)
  useChatStore.setState({
    messages: [],
    isStreaming: false,
    isThinking: false,
    sessionId: 's1',
    historyLoaded: true,
    sessions: [{ id: 's1', title: '期中总结', createdAt: 0, updatedAt: 0 }],
    selectedAgentId: 'ag1',
    streamingAgentId: null,
    streamSessionId: null,
    currentProvider: 'p',
    currentModel: 'm',
    lastUsage: null,
    lastCost: 0,
  } as never)
})

describe('ChatPage — 委托提示', () => {
  afterEach(cleanup)

  it('没有委托:对话页里没有这块', async () => {
    render(createElement(ChatPage))
    await Promise.resolve()
    expect(screen.queryByTestId('chat-delegation-notice')).toBeNull()
    expect(mocks.listDelegations).toHaveBeenCalledWith('s1')
  })

  it('有委托:对话区里显示提示与「收回」;按当前会话号列出', async () => {
    mocks.listDelegations.mockResolvedValue({ success: true, kinds: ['lab-write'] })
    render(createElement(ChatPage))
    const notice = await screen.findByTestId('chat-delegation-notice')
    expect(notice.textContent).toContain('不再逐次确认')
    fireEvent.click(screen.getByRole('button', { name: '收回' }))
    expect(mocks.revokeDelegation).toHaveBeenCalledWith('s1')
  })

  it('紧凑布局(手机)下同样显示', async () => {
    layout.compact = true
    try {
      mocks.listDelegations.mockResolvedValue({ success: true, kinds: ['settings-write'] })
      render(createElement(ChatPage))
      expect(await screen.findByTestId('chat-delegation-notice')).toBeTruthy()
    } finally {
      layout.compact = false
    }
  })
})
