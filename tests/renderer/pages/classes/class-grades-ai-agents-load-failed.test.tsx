// =============================================================
// batch 258 — 班级成绩 AI 分析:Agent 列表拉不下来时说实话,并给重试
//
// 缺陷形态:useClassGradesAiAnalysis 在 agent.list 失败(reject)时落成 `agents = []` +
// `agentsReady = true` —— 与「真的没有启用的 agent」长得一样。面板于是显示
// 「没有可用的 Agent，请先在「Agent」页启用学业分析师」:教师被支去 Agent 页,那边明明是启用的。
// 契约:
//   - 列表拉失败 → agentsError 带原因;面板显示「Agent 列表加载失败: 原因」+ 重试,不劝人去启用;
//   - 重试成功 → 错误清掉,照常选出 agent;
//   - 返回的不是列表 → 同样算失败(不静默当空);
//   - 列表真的是空的 → 行为不变(提示去启用)。
// =============================================================

import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ClassGradesAiPanel } from '../../../../src/renderer/pages/Classes/components/ClassGradesAiPanel'
import { useClassGradesAiAnalysis } from '../../../../src/renderer/pages/Classes/hooks/useClassGradesAiAnalysis'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  runManual: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    agent: { list: mocks.list, runManual: mocks.runManual },
    ai: { onStream: vi.fn(() => () => {}) },
  }),
}))

const academic = { id: 'academic', name: '学业分析师', enabled: true } as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useClassGradesAiAnalysis — Agent 列表加载失败', () => {
  it('list reject → agentsError 带原因;run 的提示是「加载失败」而不是「去启用」', async () => {
    mocks.list.mockRejectedValue(new Error('bridge down'))
    const { result } = renderHook(() => useClassGradesAiAnalysis())
    await waitFor(() => expect(result.current.agentsReady).toBe(true))
    expect(result.current.agentsError).toContain('bridge down')
    expect(result.current.agentId).toBeNull()

    await act(async () => {
      await result.current.run({} as never)
    })
    expect(result.current.message).toContain('Agent 列表加载失败')
    expect(result.current.message).toContain('bridge down')
    expect(result.current.message).not.toContain('请先在「Agent」页启用')
    expect(mocks.runManual).not.toHaveBeenCalled()
  })

  it('重试成功 → 错误清掉,照常选出 agent', async () => {
    mocks.list.mockRejectedValueOnce(new Error('bridge down'))
    const { result } = renderHook(() => useClassGradesAiAnalysis())
    await waitFor(() => expect(result.current.agentsReady).toBe(true))
    expect(result.current.agentsError).toBeTruthy()

    mocks.list.mockResolvedValue([academic])
    await act(async () => {
      await result.current.reloadAgents()
    })
    expect(result.current.agentsError).toBeNull()
    expect(result.current.agentId).toBe('academic')
    expect(result.current.agentName).toBe('学业分析师')
  })

  it('重试期间回到「加载中」,旧的错误不挂着', async () => {
    mocks.list.mockRejectedValueOnce(new Error('bridge down'))
    const { result } = renderHook(() => useClassGradesAiAnalysis())
    await waitFor(() => expect(result.current.agentsReady).toBe(true))

    let finish: (value: unknown) => void = () => {}
    mocks.list.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    let reloading: Promise<void> | undefined
    act(() => {
      reloading = result.current.reloadAgents()
    })
    expect(result.current.agentsReady).toBe(false)
    expect(result.current.agentsError).toBeNull()

    await act(async () => {
      finish([academic])
      await reloading
    })
    expect(result.current.agentsReady).toBe(true)
  })

  it('返回的不是列表 → 同样算失败,不静默当空', async () => {
    mocks.list.mockResolvedValue({ unexpected: true })
    const { result } = renderHook(() => useClassGradesAiAnalysis())
    await waitFor(() => expect(result.current.agentsReady).toBe(true))
    expect(result.current.agentsError).toBeTruthy()
    expect(result.current.agentId).toBeNull()
  })

  it('列表真的是空的 → 不算失败,提示去启用(行为不变)', async () => {
    mocks.list.mockResolvedValue([])
    const { result } = renderHook(() => useClassGradesAiAnalysis())
    await waitFor(() => expect(result.current.agentsReady).toBe(true))
    expect(result.current.agentsError).toBeNull()
    expect(result.current.agentId).toBeNull()
    await act(async () => {
      await result.current.run({} as never)
    })
    expect(result.current.message).toContain('请先在「Agent」页启用')
  })

  it('晚到的旧结果不覆盖重试后的结果', async () => {
    let finishOld: (value: unknown) => void = () => {}
    mocks.list.mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)))
    const { result } = renderHook(() => useClassGradesAiAnalysis())
    mocks.list.mockResolvedValue([academic])
    await act(async () => {
      await result.current.reloadAgents()
    })
    expect(result.current.agentId).toBe('academic')
    // 第一次(挂载时)的请求这时才回来一个空列表:不得把重试的结果盖掉
    await act(async () => {
      finishOld([])
    })
    expect(result.current.agentId).toBe('academic')
  })
})

describe('ClassGradesAiPanel — Agent 列表加载失败时的呈现', () => {
  const props = {
    examName: '期中',
    subjectLabel: '数学',
    stats: {} as never,
    avgLabel: '均分 80',
    ranked: [],
    watchlist: [],
    movement: { improved: 0, declined: 0, flat: 0 },
    canCompare: false,
  } as const

  it('显示「加载失败」与重试,不劝人去启用;重试成功后照常显示将使用的 agent', async () => {
    mocks.list.mockRejectedValueOnce(new Error('bridge down'))
    render(<ClassGradesAiPanel {...props} />)
    await waitFor(() => expect(screen.getByText(/Agent 列表加载失败/)).toBeTruthy())
    expect(screen.queryByText(/请先在「Agent」页启用/)).toBeNull()

    mocks.list.mockResolvedValue([academic])
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.getByText(/将使用/)).toBeTruthy())
    expect(screen.queryByText(/Agent 列表加载失败/)).toBeNull()
  })
})
