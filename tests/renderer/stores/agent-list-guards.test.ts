// =============================================================
// batch 32 — agent 列表 toggle 信封 + fetch 竞态守卫
// ① toggleAgent 不查 {success:false}(agent 已删)仍本地翻转 enabled
//    → UI 假启用,重启回退。须查信封,失败不翻转。
// ② fetchAgents 无序号守卫:连点刷新慢的旧列表后落盘覆盖新状态。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeAgent } from '../__fixtures__/make'
import { useAgentStore } from '../../../src/renderer/stores/agent/store'

const toggleMock = vi.fn()
const listMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  toggleMock.mockResolvedValue({ success: true })
  listMock.mockResolvedValue([])
  Object.assign(globalThis.window, {
    api: {
      agent: {
        onStatusUpdate: () => () => {},
        list: listMock,
        get: vi.fn().mockResolvedValue(null),
        toggle: toggleMock,
        update: vi.fn().mockResolvedValue({ success: true }),
        runManual: vi.fn().mockResolvedValue({ success: true }),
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
    agents: [makeAgent({ id: 'a1', enabled: false })],
    loading: false,
    isRunning: false,
    selectedAgentId: null,
    selectedDetail: null,
  })
})
afterEach(() => {
  delete (globalThis.window as { api?: unknown }).api
  vi.restoreAllMocks()
})

describe('toggleAgent — 失败信封', () => {
  it('toggle 返回 {success:false} → 不本地翻转 enabled', async () => {
    toggleMock.mockResolvedValue({ success: false, error: 'agent 已删除' })
    await useAgentStore.getState().toggleAgent('a1', true).catch(() => {})
    expect(useAgentStore.getState().agents[0].enabled).toBe(false)
  })
})

describe('fetchAgents — 竞态守卫', () => {
  it('慢的旧列表后到不覆盖新列表', async () => {
    let resolveOld: (v: unknown[]) => void = () => {}
    listMock
      .mockImplementationOnce(() => new Promise((r) => (resolveOld = r)))
      .mockImplementationOnce(async () => [makeAgent({ id: 'new', enabled: true })])
    const first = useAgentStore.getState().fetchAgents()
    const second = useAgentStore.getState().fetchAgents()
    await second
    expect(useAgentStore.getState().agents.map((a) => a.id)).toEqual(['new'])
    // 旧请求迟到
    resolveOld([makeAgent({ id: 'old', enabled: false })])
    await first
    // 仍是新列表(序号守卫丢弃旧响应)
    expect(useAgentStore.getState().agents.map((a) => a.id)).toEqual(['new'])
  })
})