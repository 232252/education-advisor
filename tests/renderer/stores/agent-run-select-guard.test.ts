// =============================================================
// batch 29 — agentStore 运行失败信封 + 切换运行态残留
// ① runAgent 只 catch reject;主进程前置校验失败返回 {success:false}
//    (agent 被删/停用)→ 无事件到达 → isRunning 永久 true,RunTab 锁死。
// ② selectAgent 不重置 isRunning:运行 A 时切到 B → isRunning 残留,
//    A 的 idle 因只处理选中 agent 被忽略 → B 面板卡死"运行中"。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '../../../src/renderer/stores/agent/store'

const runManual = vi.fn()
const agentGet = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  runManual.mockResolvedValue({ success: false, message: 'agent 已停用' })
  agentGet.mockResolvedValue({ id: 'b', name: 'B' })
  Object.assign(globalThis.window, {
    api: {
      agent: {
        onStatusUpdate: () => () => {},
        list: vi.fn().mockResolvedValue([]),
        get: agentGet,
        runManual,
        abort: vi.fn().mockResolvedValue({ success: true }),
        getSoul: vi.fn().mockResolvedValue(''),
        setSoul: vi.fn().mockResolvedValue({ success: true }),
        getRules: vi.fn().mockResolvedValue(''),
        setRules: vi.fn().mockResolvedValue({ success: true }),
      },
      settings: { get: vi.fn().mockResolvedValue({}), set: vi.fn(), reset: vi.fn() },
      chat: {
        saveMessage: vi.fn().mockResolvedValue({ success: true, id: 1 }),
        loadMessages: vi.fn().mockResolvedValue({ success: true, messages: [] }),
        deleteSession: vi.fn().mockResolvedValue({ success: true }),
        listSessions: vi.fn().mockResolvedValue({ success: true, sessions: [] }),
      },
      sys: { openDialog: vi.fn().mockResolvedValue({ canceled: true }) },
    },
  })
  useAgentStore.setState({
    agents: [],
    liveOutput: '',
    liveToolCalls: [],
    isRunning: false,
    lastExecution: null,
    lastError: null,
    selectedAgentId: null,
    selectedDetail: null,
    detailLoading: false,
  })
})

afterEach(() => {
  delete (globalThis.window as { api?: unknown }).api
  vi.restoreAllMocks()
})

describe('runAgent — 失败信封', () => {
  it('runManual 返回 {success:false} → isRunning 复位,不永久锁死', async () => {
    await useAgentStore.getState().runAgent('a', '分析')
    expect(useAgentStore.getState().isRunning).toBe(false)
  })
})

describe('selectAgent — 切换重置运行态', () => {
  it('运行 A 时切到 B → isRunning 复位,B 面板不卡死', async () => {
    useAgentStore.setState({ isRunning: true, selectedAgentId: 'a' })
    await useAgentStore.getState().selectAgent('b')
    expect(useAgentStore.getState().selectedAgentId).toBe('b')
    expect(useAgentStore.getState().isRunning).toBe(false)
  })
})