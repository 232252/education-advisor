// =============================================================
// batch 41 — useSchedulerData toggle/runNow 须查失败信封
// cron.toggle/runNow 契约为 {success:boolean} 不抛异常,失败时仅
// .catch 永不触发 → 无提示;runNow 失败还照排 2s 刷新。
// 契约: 失败信封 → toast.error 可见告警。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  toggle: vi.fn(),
  runNow: vi.fn(),
  list: vi.fn(),
  getLogs: vi.fn(),
  agentList: vi.fn(),
  onStatusUpdate: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    cron: {
      toggle: mocks.toggle,
      runNow: mocks.runNow,
      list: mocks.list,
      getLogs: mocks.getLogs,
      onStatusUpdate: mocks.onStatusUpdate,
      remove: vi.fn(),
      add: vi.fn(),
      update: vi.fn(),
    },
    agent: { list: mocks.agentList },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: mocks.toastError, success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useSchedulerData } from '../../../../src/renderer/pages/Scheduler/hooks/useSchedulerData'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.list.mockResolvedValue([])
  mocks.getLogs.mockResolvedValue([])
  mocks.agentList.mockResolvedValue([])
  mocks.onStatusUpdate.mockReturnValue(vi.fn())
})

describe('useSchedulerData — 动作失败信封', () => {
  it('toggle resolve {success:false} → toast.error(不静默)', async () => {
    mocks.toggle.mockResolvedValue({ success: false })
    const { result } = renderHook(() => useSchedulerData())
    await act(async () => {
      await result.current.handleToggle('t1', true)
    })
    expect(mocks.toastError).toHaveBeenCalled()
  })

  it('runNow resolve {success:false} → toast.error(不静默)', async () => {
    mocks.runNow.mockResolvedValue({ success: false })
    const { result } = renderHook(() => useSchedulerData())
    await act(async () => {
      await result.current.handleRunNow('t1')
    })
    expect(mocks.toastError).toHaveBeenCalled()
  })

  it('toggle 成功 → 不告警(回归锚)', async () => {
    mocks.toggle.mockResolvedValue({ success: true })
    const { result } = renderHook(() => useSchedulerData())
    await act(async () => {
      await result.current.handleToggle('t1', true)
    })
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})