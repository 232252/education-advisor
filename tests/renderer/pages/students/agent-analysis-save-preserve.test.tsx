// =============================================================
// batch 67 — saveAiResult 用可能过期的 profileData 全量覆盖
// profileData 拉取失败兜底 {}(useStudentProfileData),此时保存
// {...profileData, aiAnalysis} 把磁盘上电话/家庭/健康字段全抹掉。
// 契约: 保存前重拉最新档案合并 AI 字段;重拉失败拒存(不覆盖)。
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
// 拉取失败兜底的空档案(缺陷触发条件)
const emptyProfile = {} as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe('saveAiResult — 档案字段保全', () => {
  it('保存前重拉最新档案合并: 磁盘既有字段不丢', async () => {
    mocks.profileGet.mockResolvedValue({
      success: true,
      data: { phone: '13500000000', address: '某地址', fatherName: '张父' },
    })
    mocks.profileSet.mockResolvedValue({ success: true })
    const { result } = renderHook(() => useAgentAnalysis(student, [], emptyProfile))
    await act(async () => {
      await result.current.saveAiResult()
    })
    expect(mocks.profileGet).toHaveBeenCalledWith('张三')
    const setArg = mocks.profileSet.mock.calls[0][1] as Record<string, unknown>
    // 缺陷形态: {...emptyProfile, aiAnalysis} → phone/address/fatherName 全丢
    expect(setArg.phone).toBe('13500000000')
    expect(setArg.address).toBe('某地址')
    expect(setArg.fatherName).toBe('张父')
    expect(setArg.aiAnalyzedAt).toBeTruthy()
  })

  it('重拉失败拒存: 不调 set(不用空档案覆盖)', async () => {
    mocks.profileGet.mockResolvedValue({ success: false, error: 'db busy' })
    const { result } = renderHook(() => useAgentAnalysis(student, [], emptyProfile))
    await act(async () => {
      await result.current.saveAiResult()
    })
    expect(mocks.profileSet).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalled()
    expect(result.current.aiSaved).toBe(false)
  })

  it('重拉抛错同样拒存', async () => {
    mocks.profileGet.mockRejectedValue(new Error('ipc down'))
    const { result } = renderHook(() => useAgentAnalysis(student, [], emptyProfile))
    await act(async () => {
      await result.current.saveAiResult()
    })
    expect(mocks.profileSet).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalled()
  })
})