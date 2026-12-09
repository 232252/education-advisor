// =============================================================
// GradingPage — 「完全交给 AI」入口、批完汇报卡的数据、通知点开的 ?task_id= 定位
// 契约:
//   - 页头有「完全交给 AI」按钮, 点了开弹层; 弹层要打开任务时页面上选中它;
//   - 选中任务的批完汇报(from gradingCompletionStore)交给任务详情;
//   - /grading?task_id=<id>: 列表拿到之后自动选中那个任务并清掉参数;
//     列表里没有这个任务就只清参数; 列表还没拿到之前不动。
// 子组件(任务详情、弹层)用替身, 这里只看页面怎么接。
// =============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GradingTask } from '@shared/types'

const mocks = vi.hoisted(() => ({
  listTasks: vi.fn(),
  getTask: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  errText: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  getAPI: () => ({
    grading: { listTasks: mocks.listTasks, getTask: mocks.getTask },
    academic: { getConfig: async () => ({ success: true, data: { subjects: [] } }) },
  }),
}))
vi.mock('../../../../src/renderer/stores/student/store', () => {
  const state = { items: [] as unknown[] }
  const useStudentStore = Object.assign(
    (selector: (s: typeof state) => unknown) => selector(state),
    { getState: () => ({ fetchItems: async () => undefined }) },
  )
  return { useStudentStore }
})
vi.mock('../../../../src/renderer/stores/class/store', () => {
  const state = { items: [] as unknown[] }
  const useClassStore = Object.assign(
    (selector: (s: typeof state) => unknown) => selector(state),
    { getState: () => ({ fetchItems: async () => undefined }) },
  )
  return { useClassStore }
})
vi.mock('../../../../src/renderer/pages/Grading/components/TaskDetail', () => ({
  TaskDetail: (props: { task: GradingTask; completion?: { heldBack: boolean } }) => (
    <div data-testid="detail" data-task={props.task.id} data-held={props.completion?.heldBack ?? 'none'}>
      {props.task.name}
    </div>
  ),
}))
vi.mock('../../../../src/renderer/pages/Grading/components/AutopilotDialog', () => ({
  AutopilotDialog: (props: { onClose: () => void; onOpenTask: (taskId: string) => void }) => (
    <div data-testid="autopilot-dialog">
      <button type="button" onClick={() => props.onOpenTask('t2')}>
        stub-open-task
      </button>
      <button type="button" onClick={props.onClose}>
        stub-close
      </button>
    </div>
  ),
}))

import { GradingPage } from '../../../../src/renderer/pages/Grading/GradingPage'
import { useGradingCompletionStore } from '../../../../src/renderer/stores/gradingCompletionStore'

function task(id: string, extra: Partial<GradingTask> = {}): GradingTask {
  return { id, name: `任务 ${id}`, semester: 's', status: 'ready', rubric: [], papers: [], createdAt: '', updatedAt: '', ...extra } as GradingTask
}

/** 路由参数探针: 看定位之后 ?task_id= 有没有被清掉 */
function SearchProbe() {
  const [params] = useSearchParams()
  return <div data-testid="search-probe">{params.toString()}</div>
}

function mount(url = '/grading') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <GradingPage />
      <SearchProbe />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  useGradingCompletionStore.getState().clear()
  mocks.listTasks.mockResolvedValue({ success: true, data: [task('t1'), task('t2')] })
  mocks.getTask.mockImplementation(async (id: string) => ({ success: true, data: task(id) }))
})

describe('GradingPage — 完全交给 AI', () => {
  it('页头有「完全交给 AI」按钮; 点了开弹层, 弹层要打开任务时页面上选中它', async () => {
    mount()
    await screen.findByText('任务 t1')
    expect(screen.queryByTestId('autopilot-dialog')).toBeNull()
    fireEvent.click(screen.getByTestId('grading-autopilot-open'))
    expect(screen.getByTestId('autopilot-dialog')).toBeTruthy()
    fireEvent.click(screen.getByText('stub-open-task'))
    await waitFor(() => expect(screen.getByTestId('detail').getAttribute('data-task')).toBe('t2'))
    expect(mocks.getTask).toHaveBeenCalledWith('t2')
  })

  it('弹层关掉就收起', async () => {
    mount()
    await screen.findByText('任务 t1')
    fireEvent.click(screen.getByTestId('grading-autopilot-open'))
    fireEvent.click(screen.getByText('stub-close'))
    expect(screen.queryByTestId('autopilot-dialog')).toBeNull()
  })

  it('选中任务的批完汇报交给任务详情(被拦下没发布的那一次)', async () => {
    mount()
    await screen.findByText('任务 t1')
    useGradingCompletionStore.getState().record({
      taskId: 't1',
      taskName: '任务 t1',
      kind: 'exam',
      status: 'review',
      gradedCount: 2,
      failedCount: 0,
      aborted: false,
      published: false,
      heldBack: true,
      attention: { unrecognized: [], failed: 1, lowConfidence: 0, disputed: 0, total: 1 },
    })
    fireEvent.click(screen.getByText('任务 t1'))
    await waitFor(() => expect(screen.getByTestId('detail').getAttribute('data-task')).toBe('t1'))
    expect(screen.getByTestId('detail').getAttribute('data-held')).toBe('true')
    // 没有汇报的任务: 详情拿不到 completion
    fireEvent.click(screen.getByText('任务 t2'))
    await waitFor(() => expect(screen.getByTestId('detail').getAttribute('data-held')).toBe('none'))
  })
})

describe('GradingPage — 通知点开的 ?task_id= 定位', () => {
  it('列表拿到之后自动选中那个任务, 并清掉参数', async () => {
    mount('/grading?task_id=t2')
    await waitFor(() => expect(screen.getByTestId('detail').getAttribute('data-task')).toBe('t2'))
    await waitFor(() => expect(screen.getByTestId('search-probe').textContent).toBe(''))
  })

  it('列表里没有这个任务: 不选, 参数照样清掉', async () => {
    mount('/grading?task_id=nope')
    await screen.findByText('任务 t1')
    await waitFor(() => expect(screen.getByTestId('search-probe').textContent).toBe(''))
    expect(screen.queryByTestId('detail')).toBeNull()
  })

  it('列表还没拿到之前不消费参数', async () => {
    mocks.listTasks.mockReturnValueOnce(new Promise(() => {}))
    mount('/grading?task_id=t2')
    await screen.findByTestId('search-probe')
    expect(screen.getByTestId('search-probe').textContent).toBe('task_id=t2')
    expect(mocks.getTask).not.toHaveBeenCalled()
  })

  it('列表第一次拉取失败(不回到骨架屏了, 但还没真正拿到过): 参数留着, 等刷新拿到列表后再定位', async () => {
    mocks.listTasks.mockResolvedValueOnce({ success: false, error: 'db locked' })
    mount('/grading?task_id=t2')
    // 失败的反馈条出来了 = 这次拉取已经结束
    await screen.findByText('db locked')
    expect(screen.getByTestId('search-probe').textContent).toBe('task_id=t2')
    expect(mocks.getTask).not.toHaveBeenCalledWith('t2')
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(screen.getByTestId('detail').getAttribute('data-task')).toBe('t2'))
    await waitFor(() => expect(screen.getByTestId('search-probe').textContent).toBe(''))
  })
})
