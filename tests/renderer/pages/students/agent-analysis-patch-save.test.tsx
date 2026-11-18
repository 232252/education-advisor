// =============================================================
// batch 112 — saveAiResult 读-改-写全量覆写丢并发编辑
// batch67 的"重拉后 set"仍是 get→set 两步: 两步之间档案页并发
// 保存的字段被旧快照全量覆盖抹掉(profile 锁只保单次调用原子)。
// 契约: 只发送 AI 补丁字段,由主进程 profileService.update 在锁内
// 读-改-写合并 — 渲染端不再全量覆写。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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
const staleProfile = { phone: '13500000001' } as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.profileSet.mockResolvedValue({ success: true })
})

describe('saveAiResult — 补丁式保存', () => {
  it('只发送 AI 字段补丁,不全量覆写(缺陷形态: 展开旧快照)', async () => {
    const { result } = renderHook(() => useAgentAnalysis(student, [], staleProfile))
    await act(async () => {
      await result.current.saveAiResult()
    })
    expect(mocks.profileSet).toHaveBeenCalledTimes(1)
    const arg = mocks.profileSet.mock.calls[0][1] as Record<string, unknown>
    // 契约: 载荷只含 AI 字段 — 电话等其余字段由主进程锁内合并保留
    expect(Object.keys(arg).sort()).toEqual(['aiAnalysis', 'aiAnalyzedAt'])
    expect(arg.aiAnalyzedAt).toBeTruthy()
    // 不得携带渲染端快照里的电话(可能与磁盘并发编辑冲突)
    expect(arg.phone).toBeUndefined()
  })

  it('不再依赖渲染端重拉(主进程锁内读最新)', async () => {
    const { result } = renderHook(() => useAgentAnalysis(student, [], staleProfile))
    await act(async () => {
      await result.current.saveAiResult()
    })
    expect(mocks.profileGet).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).toHaveBeenCalled()
    expect(result.current.aiSaved).toBe(true)
  })

  it('保存失败信封 → 错误提示(回归锚)', async () => {
    mocks.profileSet.mockResolvedValue({ success: false, error: 'db busy' })
    const { result } = renderHook(() => useAgentAnalysis(student, [], staleProfile))
    await act(async () => {
      await result.current.saveAiResult()
    })
    expect(mocks.toastError).toHaveBeenCalled()
    expect(result.current.aiSaved).toBe(false)
  })
})
