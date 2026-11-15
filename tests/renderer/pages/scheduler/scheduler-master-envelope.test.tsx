// =============================================================
// batch 42 — SchedulerPage 总开关须查 settings.set 失败信封
// settings.set 返回 {success,error} 未检查,失败仍 setSchedulerEnabled
// + toast.success,UI 与真实设置背离。契约: 失败信封 → toast.error,
// 不翻转 UI 状态。
// =============================================================

import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  settingsSet: vi.fn(),
  settingsGet: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    settings: { set: mocks.settingsSet, get: mocks.settingsGet },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, warning: vi.fn(), info: vi.fn() },
}))
vi.mock('../../../../src/renderer/pages/Scheduler/hooks/useSchedulerData', () => ({
  useSchedulerData: () => ({
    tasks: [],
    logs: [],
    agents: [],
    loading: false,
    reload: vi.fn(),
    handleToggle: vi.fn(),
    handleRunNow: vi.fn(),
    handleRemove: vi.fn(),
    handleCreate: vi.fn(),
    handleEdit: vi.fn(),
    confirmState: { open: false },
    setConfirmState: vi.fn(),
  }),
}))
vi.mock('../../../../src/renderer/pages/Scheduler/components/NewTaskForm', () => ({
  NewTaskForm: () => <div data-testid="form" />,
}))
vi.mock('../../../../src/renderer/pages/Scheduler/components/TaskCard', () => ({
  TaskCard: () => <div data-testid="task" />,
}))
vi.mock('../../../../src/renderer/pages/Scheduler/components/ExecutionLogPanel', () => ({
  ExecutionLogPanel: () => <div data-testid="log" />,
}))

import { SchedulerPage } from '../../../../src/renderer/pages/Scheduler/SchedulerPage'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.settingsGet.mockResolvedValue({ general: { schedulerEnabled: true } })
})

describe('SchedulerPage — 总开关失败信封', () => {
  it('settings.set resolve {success:false} → toast.error 且不报成功', async () => {
    mocks.settingsSet.mockResolvedValue({ success: false, error: 'disk full' })
    render(<SchedulerPage />)
    await act(async () => {
      await Promise.resolve()
    })
    // 总开关当前为开,点击切换为关(走 applyMaster(false))
    const toggle = screen.getByRole('switch')
    await act(async () => {
      fireEvent.click(toggle)
      await Promise.resolve()
    })
    expect(mocks.toastError).toHaveBeenCalled()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('settings.set 成功 → toast.success(回归锚)', async () => {
    mocks.settingsSet.mockResolvedValue({ success: true })
    render(<SchedulerPage />)
    await act(async () => {
      await Promise.resolve()
    })
    const toggle = screen.getByRole('switch')
    await act(async () => {
      fireEvent.click(toggle)
      await Promise.resolve()
    })
    expect(mocks.toastSuccess).toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})