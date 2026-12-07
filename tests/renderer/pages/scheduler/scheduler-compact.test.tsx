// =============================================================
// SchedulerPage — 紧凑布局 (ADR 0015)
// 覆盖: 手机上右侧常驻的执行日志不占宽度, 收进抽屉 ——
//       页头「全部执行日志」看全部; 任务卡展开区里的「查看执行日志」只看这一个任务;
//       桌面布局日志常驻右侧, 任务卡拿不到这个回调
// =============================================================

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const layout = vi.hoisted(() => ({ compact: true }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

const state = vi.hoisted(() => ({ taskCardProps: [] as Array<{ onShowLogs?: () => void }> }))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    settings: { set: vi.fn(), get: vi.fn(async () => ({ general: { schedulerEnabled: true } })) },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('../../../../src/renderer/pages/Scheduler/hooks/useSchedulerData', () => ({
  useSchedulerData: () => ({
    tasks: [{ id: 't1', name: '晨检', agentId: 'ag1', expression: '0 7 * * *', enabled: true, prompt: '检查' }],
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
  TaskCard: (props: { onShowLogs?: () => void }) => {
    state.taskCardProps.push(props)
    return <div data-testid="task" />
  },
}))
vi.mock('../../../../src/renderer/pages/Scheduler/components/ExecutionLogPanel', () => ({
  ExecutionLogPanel: ({ selectedTaskId, fullWidth }: { selectedTaskId: string | null; fullWidth?: boolean }) => (
    <div data-testid="log" data-task={selectedTaskId ?? 'all'} data-full={String(Boolean(fullWidth))} />
  ),
}))

import { SchedulerPage } from '../../../../src/renderer/pages/Scheduler/SchedulerPage'

async function renderPage() {
  const rendered = render(<SchedulerPage />)
  await act(async () => {
    await Promise.resolve()
  })
  return rendered
}

beforeEach(() => {
  vi.clearAllMocks()
  state.taskCardProps.length = 0
})
afterEach(cleanup)

describe('SchedulerPage 紧凑布局', () => {
  it('页头「全部执行日志」打开抽屉看全部; 右侧不再常驻日志面板', async () => {
    layout.compact = true
    await renderPage()
    expect(screen.queryByTestId('log')).toBeNull()
    fireEvent.click(screen.getByTestId('scheduler-all-logs'))
    const sheet = screen.getByTestId('scheduler-log-sheet')
    const log = within(sheet).getByTestId('log')
    expect(log.getAttribute('data-task')).toBe('all')
    expect(log.getAttribute('data-full')).toBe('true')
    fireEvent.click(within(sheet).getByTestId('sheet-back'))
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByTestId('scheduler-log-sheet')).toBeNull()
  })

  it('任务卡拿到「查看执行日志」的回调, 调用后抽屉里只看这一个任务', async () => {
    layout.compact = true
    await renderPage()
    const showLogs = state.taskCardProps[0]?.onShowLogs
    expect(typeof showLogs).toBe('function')
    await act(async () => {
      showLogs?.()
    })
    const log = screen.getByTestId('scheduler-log-sheet').querySelector('[data-testid="log"]')
    expect(log?.getAttribute('data-task')).toBe('t1')
  })
})

describe('SchedulerPage 桌面布局不受影响', () => {
  it('日志面板常驻 (不是通栏), 页头没有「全部执行日志」, 任务卡没有这个回调', async () => {
    layout.compact = false
    await renderPage()
    const log = screen.getByTestId('log')
    expect(log.getAttribute('data-full')).toBe('false')
    expect(screen.queryByTestId('scheduler-all-logs')).toBeNull()
    expect(screen.queryByTestId('scheduler-log-sheet')).toBeNull()
    expect(state.taskCardProps[0]?.onShowLogs).toBeUndefined()
  })
})
