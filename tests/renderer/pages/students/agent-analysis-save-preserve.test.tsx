// =============================================================
// batch 67→112 — saveAiResult 档案字段保全(契约演进)
// batch67 修"过期快照全量覆盖",方案是渲染端重拉后合并 set;
// batch112 发现 get→set 两步间并发编辑仍被旧快照覆盖,改为补丁式:
// 只发 AI 字段,主进程 profileService.update 锁内读-改-写合并。
// 契约: 载荷只含 AI 字段(磁盘其余字段由主进程保全);失败信封告警。
// =============================================================

import { renderHook, act } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  profileSet: vi.fn(),
  profileGet: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    profile: { set: mocks.profileSet, get: mocks.profileGet },
    agent: { runManual: vi.fn(), abort: vi.fn(), listAgents: vi.fn().mockResolvedValue([]) },
  }),
  errText: (e: unknown) => String(e),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: mocks.toastError, success: mocks.toastSuccess, warning: vi.fn(), info: vi.fn() },
}))
vi.mock('../../../../src/renderer/stores/agent/store', () => ({
  useAgentStore: {
    getState: () => ({ subscribeStatus: () => () => {}, agents: [] }),
  },
}))

import { useAgentAnalysis } from '../../../../src/renderer/pages/Students/hooks/useAgentAnalysis'

const student = { name: '张三', score: 90, risk: '低', events_count: 3 } as never
// 拉取失败兜底的空档案(原缺陷触发条件;补丁式下不再参与载荷)
const emptyProfile = {} as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe('saveAiResult — 档案字段保全(补丁式)', () => {
  it('载荷只含 AI 字段: 磁盘既有字段由主进程锁内合并保全', async () => {
    mocks.profileSet.mockResolvedValue({ success: true })
    const { result } = renderHook(() => useAgentAnalysis(student, [], emptyProfile))
    await act(async () => {
      await result.current.saveAiResult()
    })
    const setArg = mocks.profileSet.mock.calls[0][1] as Record<string, unknown>
    // 缺陷形态(batch67 前): {...emptyProfile, aiAnalysis} 全量覆盖丢字段;
    // batch112 契约: 不展开任何快照,只发 AI 补丁。
    expect(Object.keys(setArg).sort()).toEqual(['aiAnalysis', 'aiAnalyzedAt'])
    expect(setArg.aiAnalyzedAt).toBeTruthy()
  })

  it('保存失败信封 → 错误提示,不标已保存', async () => {
    mocks.profileSet.mockResolvedValue({ success: false, error: 'db busy' })
    const { result } = renderHook(() => useAgentAnalysis(student, [], emptyProfile))
    await act(async () => {
      await result.current.saveAiResult()
    })
    expect(mocks.toastError).toHaveBeenCalled()
    expect(result.current.aiSaved).toBe(false)
  })

  it('保存抛错 → 错误提示', async () => {
    mocks.profileSet.mockRejectedValue(new Error('ipc down'))
    const { result } = renderHook(() => useAgentAnalysis(student, [], emptyProfile))
    await act(async () => {
      await result.current.saveAiResult()
    })
    expect(mocks.toastError).toHaveBeenCalled()
    expect(result.current.aiSaved).toBe(false)
  })
})
