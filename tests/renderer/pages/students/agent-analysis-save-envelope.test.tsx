// =============================================================
// batch 39 — useAgentAnalysis.saveAiResult 须查失败信封
// if (result.success) 无 else: profile.set 返回 {success:false}
// (DB 未就绪,handleIpc 不 reject)时静默无操作无 toast,用户点
// "保存结果"无任何反馈。契约: 失败信封 → toast.error 可见告警。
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
    // batch67: saveAiResult 保存前重拉最新档案合并(防过期/空档案覆盖)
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
const profileData = {} as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.profileGet.mockResolvedValue({ success: true, data: {} })
})

describe('useAgentAnalysis.saveAiResult — 失败信封', () => {
  it('profile.set resolve {success:false} → toast.error(不静默)', async () => {
    mocks.profileSet.mockResolvedValue({ success: false, error: 'db not ready' })
    const { result } = renderHook(() => useAgentAnalysis(student, [], profileData))
    await act(async () => {
      await result.current.saveAiResult()
    })
    expect(mocks.toastError).toHaveBeenCalled()
    expect(result.current.aiSaved).toBe(false)
  })

  it('profile.set resolve {success:true} → 标记已保存(回归锚)', async () => {
    mocks.profileSet.mockResolvedValue({ success: true })
    const { result } = renderHook(() => useAgentAnalysis(student, [], profileData))
    await act(async () => {
      await result.current.saveAiResult()
    })
    expect(mocks.toastSuccess).toHaveBeenCalled()
    expect(result.current.aiSaved).toBe(true)
  })
})