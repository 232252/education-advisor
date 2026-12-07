// =============================================================
// ChatPage — 紧凑布局 (ADR 0015)
// 覆盖: 手机上没有左侧会话栏, 顶栏是「会话 / 新对话 / 对话设置」;
//       会话列表与对话设置各自是一个全屏抽屉;
//       输入法组字中的回车不发送 (桌面同样受益); 输入框的回车键是「发送」;
//       桌面布局仍是左侧会话栏 + 顶部工具栏
// =============================================================

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const layout = vi.hoisted(() => ({ compact: true }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

const mocks = vi.hoisted(() => ({
  runManual: vi.fn(),
  abort: vi.fn(),
  pickFile: vi.fn(),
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
  }),
  errText: (e: unknown) => String(e),
}))

vi.mock('../../../../src/renderer/lib/dialog', () => ({
  pickFile: mocks.pickFile,
  saveAs: vi.fn(),
}))

vi.mock('../../../../src/renderer/stores/toastStore', async () => (await import('../../helpers/mock-toast')).mockToastStore)

vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (key: string, fallback?: string) => fallback ?? key, lang: 'zh' }),
  tr: (_key: string, _vars: Record<string, string>, fallback?: string) => fallback ?? _key,
  t: (key: string, fallback?: string) => fallback ?? key,
  setLang: vi.fn(() => Promise.resolve()),
}))

import { toastMocks } from '../../helpers/mock-toast'
import { flushStreamDeltas } from '../../../../src/renderer/stores/chat/delta-batch'
import { useAgentStore } from '../../../../src/renderer/stores/agent/store'
import { useChatStore } from '../../../../src/renderer/stores/chat/store'
import { ChatPage } from '../../../../src/renderer/pages/Chat/ChatPage'

const textarea = () => screen.getByRole('textbox') as HTMLTextAreaElement

function renderPage() {
  // Sheet 就地渲染, 不需要路由
  return render(createElement(ChatPage))
}

beforeEach(() => {
  vi.clearAllMocks()
  flushStreamDeltas()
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

describe('ChatPage 紧凑布局', () => {
  afterEach(cleanup)

  it('没有左侧会话栏; 顶栏显示当前会话标题与三个入口', () => {
    layout.compact = true
    renderPage()
    expect(screen.queryByTestId('session-sidebar')).toBeNull()
    expect(screen.getByTestId('chat-compact-bar')).toBeTruthy()
    expect(screen.getByTestId('chat-compact-session-title').textContent).toBe('期中总结')
    expect(screen.getByTestId('chat-compact-new')).toBeTruthy()
    expect(screen.getByTestId('chat-compact-settings')).toBeTruthy()
    expect(screen.queryByTestId('chat-sessions-sheet')).toBeNull()
    expect(screen.queryByTestId('chat-settings-sheet')).toBeNull()
  })

  it('会话列表在抽屉里: 点开 → 里面是同一个会话栏组件 → 返回键收起', () => {
    layout.compact = true
    renderPage()
    fireEvent.click(screen.getByTestId('chat-compact-sessions'))
    const sheet = screen.getByTestId('chat-sessions-sheet')
    expect(within(sheet).getByTestId('session-sidebar-sheet-body')).toBeTruthy()
    expect(within(sheet).getByText('期中总结')).toBeTruthy()
    fireEvent.click(within(sheet).getByTestId('sheet-back'))
    expect(screen.queryByTestId('chat-sessions-sheet')).toBeNull()
  })

  it('对话设置在抽屉里: 四个选择器 + 模型, 竖着排', async () => {
    layout.compact = true
    renderPage()
    fireEvent.click(screen.getByTestId('chat-compact-settings'))
    const sheet = screen.getByTestId('chat-settings-sheet')
    expect(within(sheet).getByTestId('chat-toolbar-compact')).toBeTruthy()
    const selects = within(sheet).getAllByRole('combobox')
    expect(selects).toHaveLength(3)
    expect(selects[0].getAttribute('title')).toBe('选择 Agent')
    expect(selects[2].getAttribute('aria-label')).toBe('对话模式')
    // 竖着排: 每个选择器占满一行
    for (const select of selects) expect(select.className).toContain('w-full')
    expect(within(sheet).getByText('选择模型...')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('chat-settings-sheet')).toBeNull()
  })

  it('输入法组字中的回车不发送 (isComposing 与 keyCode 229 两种报法)', async () => {
    layout.compact = true
    mocks.runManual.mockResolvedValue({ success: true })
    renderPage()
    fireEvent.change(textarea(), { target: { value: 'nihao' } })
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter', isComposing: true })
    })
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter', keyCode: 229 })
    })
    expect(mocks.runManual).not.toHaveBeenCalled()
    expect(textarea().value).toBe('nihao')
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' })
    })
    expect(mocks.runManual).toHaveBeenCalledTimes(1)
  })

  it('输入框的回车键在手机键盘上显示为「发送」', () => {
    layout.compact = true
    renderPage()
    expect(textarea().getAttribute('enterkeyhint')).toBe('send')
  })
})

describe('ChatPage 桌面布局不受影响', () => {
  it('仍是左侧会话栏, 没有紧凑顶栏与抽屉', () => {
    layout.compact = false
    renderPage()
    expect(screen.getByTestId('session-sidebar')).toBeTruthy()
    expect(screen.queryByTestId('chat-compact-bar')).toBeNull()
    expect(screen.queryByTestId('chat-sessions-sheet')).toBeNull()
    expect(toastMocks.warning).not.toHaveBeenCalled()
  })
})
