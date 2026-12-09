// =============================================================
// useGradingData — 一键全包与批完汇报
// 契约:
//   - autopilot 把回执原样交给弹层: 输入有问题(任务没建)是 failed + 错误文字;
//     建好任务之后某一步没走完是 outcome 且 ok=false、带 taskId —— 两种都不抛、不进 errorMsg;
//   - 不管走没走完, 只要调用过就刷新任务列表(新建的任务要出现在列表里);
//   - 批完汇报到了(gradingCompletionStore 记一条)自动刷新列表与当前详情;
//   - listReady: 列表成功拿到过才为真(通知点开的 ?task_id= 定位要等它)。
// =============================================================

import { act, waitFor } from '@testing-library/react'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GradingAutopilotOutcome } from '@shared/api/grading'
import type { GradingTask } from '@shared/types'

const mocks = vi.hoisted(() => ({
  listTasks: vi.fn(),
  getTask: vi.fn(),
  autopilot: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  errText: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  getAPI: () => ({
    grading: {
      listTasks: mocks.listTasks,
      getTask: mocks.getTask,
      autopilot: mocks.autopilot,
    },
  }),
}))

import { useGradingData } from '../../../../src/renderer/pages/Grading/hooks/useGradingData'
import { useGradingCompletionStore } from '../../../../src/renderer/stores/gradingCompletionStore'

function task(id: string, extra: Partial<GradingTask> = {}): GradingTask {
  return { id, ...extra } as GradingTask
}

const STARTED: GradingAutopilotOutcome = {
  ok: true,
  taskId: 't9',
  name: '九班专题',
  semester: 's',
  kind: 'exam',
  rubricQuestions: 5,
  papers: 40,
  assigned: 38,
  unresolved: 2,
  merged: 0,
  duplicates: [],
  gradingStarted: true,
  autoPublish: true,
  gradingStrategy: 'standard',
  hint: 'x',
}

const STOPPED: GradingAutopilotOutcome = {
  ok: false,
  taskId: 't9',
  taskName: '九班专题',
  stage: 'run',
  error: '批改模型不存在: p/m',
  hint: 'x',
}

async function mount() {
  const h = renderHook(() => useGradingData())
  await waitFor(() => expect(h.result.current.loading).toBe(false))
  return h
}

beforeEach(() => {
  vi.clearAllMocks()
  useGradingCompletionStore.getState().clear()
  mocks.listTasks.mockResolvedValue({ success: true, data: [task('t1')] })
  mocks.getTask.mockImplementation(async (id: string) => ({ success: true, data: task(id) }))
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useGradingData — autopilot', () => {
  it('走完了: 回执原样返回, 任务列表刷新', async () => {
    mocks.autopilot.mockResolvedValue({ success: true, data: STARTED })
    const h = await mount()
    expect(mocks.listTasks).toHaveBeenCalledTimes(1)
    let result: Awaited<ReturnType<typeof h.result.current.autopilot>> | undefined
    await act(async () => {
      result = await h.result.current.autopilot({
        name: '九班专题',
        kind: 'exam',
        homeworkRefs: ['C:/tmp/a.jpg'],
      })
    })
    expect(result).toEqual({ status: 'outcome', outcome: STARTED })
    expect(mocks.autopilot).toHaveBeenCalledWith({
      name: '九班专题',
      kind: 'exam',
      homeworkRefs: ['C:/tmp/a.jpg'],
    })
    expect(mocks.listTasks).toHaveBeenCalledTimes(2)
    expect(h.result.current.errorMsg).toBeNull()
    expect(h.result.current.busy).toBe(false)
  })

  it('建好任务后某一步没走完: 还是 outcome(ok=false 带 taskId), 不算输入失败', async () => {
    mocks.autopilot.mockResolvedValue({ success: true, data: STOPPED })
    const h = await mount()
    let result: Awaited<ReturnType<typeof h.result.current.autopilot>> | undefined
    await act(async () => {
      result = await h.result.current.autopilot({
        name: '九班专题',
        kind: 'exam',
        homeworkRefs: ['C:/tmp/a.jpg'],
      })
    })
    expect(result).toEqual({ status: 'outcome', outcome: STOPPED })
    expect(mocks.listTasks).toHaveBeenCalledTimes(2)
  })

  it('输入有问题(任务没建): 失败信封转成 failed + 错误文字, 不刷新列表也不进 errorMsg', async () => {
    mocks.autopilot.mockResolvedValue({ success: false, error: '找不到文件或文件夹: C:/nope' })
    const h = await mount()
    let result: Awaited<ReturnType<typeof h.result.current.autopilot>> | undefined
    await act(async () => {
      result = await h.result.current.autopilot({
        name: '九班专题',
        kind: 'exam',
        homeworkRefs: ['C:/nope'],
      })
    })
    expect(result).toEqual({ status: 'failed', error: '找不到文件或文件夹: C:/nope' })
    expect(mocks.listTasks).toHaveBeenCalledTimes(1)
    expect(h.result.current.errorMsg).toBeNull()
  })

  it('调用本身被拒(网页版断线): failed + 错误文字; 信封缺 data 按失败处理', async () => {
    const h = await mount()
    let result: Awaited<ReturnType<typeof h.result.current.autopilot>> | undefined
    mocks.autopilot.mockRejectedValueOnce(new Error('网络断了'))
    await act(async () => {
      result = await h.result.current.autopilot({
        name: 'x',
        kind: 'homework',
        homeworkRefs: ['C:/tmp/a.jpg'],
      })
    })
    expect(result).toEqual({ status: 'failed', error: '网络断了' })

    mocks.autopilot.mockResolvedValueOnce({ success: true })
    await act(async () => {
      result = await h.result.current.autopilot({
        name: 'x',
        kind: 'homework',
        homeworkRefs: ['C:/tmp/a.jpg'],
      })
    })
    expect(result?.status).toBe('failed')
  })
})

describe('useGradingData — 批完汇报与列表就绪', () => {
  it('listReady: 列表成功拿到过才为真; 拉取失败时保持 false', async () => {
    mocks.listTasks.mockResolvedValueOnce({ success: false, error: 'boom' })
    const h = renderHook(() => useGradingData())
    await waitFor(() => expect(h.result.current.loading).toBe(false))
    expect(h.result.current.listReady).toBe(false)
    mocks.listTasks.mockResolvedValue({ success: true, data: [task('t1')] })
    await act(async () => {
      await h.result.current.loadTasks()
    })
    expect(h.result.current.listReady).toBe(true)
  })

  it('批完汇报到了: 刷新任务列表(没选任务也刷), 状态从批改中变成待复核', async () => {
    const h = await mount()
    expect(mocks.listTasks).toHaveBeenCalledTimes(1)
    mocks.listTasks.mockResolvedValue({ success: true, data: [task('t1', { status: 'review' })] })
    await act(async () => {
      useGradingCompletionStore.getState().record({
        taskId: 't1',
        taskName: '九班专题',
        kind: 'exam',
        status: 'review',
        gradedCount: 2,
        failedCount: 0,
        aborted: false,
        published: false,
        heldBack: true,
        attention: { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 },
      })
    })
    await waitFor(() => expect(h.result.current.tasks[0]?.status).toBe('review'))
    expect(mocks.listTasks).toHaveBeenCalledTimes(2)
  })

  it('选中的任务批完了: 详情也刷新', async () => {
    const h = await mount()
    await act(async () => {
      h.result.current.selectTask('t1')
    })
    await waitFor(() => expect(h.result.current.detail?.id).toBe('t1'))
    const before = mocks.getTask.mock.calls.length
    await act(async () => {
      useGradingCompletionStore.getState().record({
        taskId: 't1',
        taskName: 'x',
        kind: 'exam',
        status: 'published',
        gradedCount: 1,
        failedCount: 0,
        aborted: false,
        published: true,
        heldBack: false,
        attention: { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 },
      })
    })
    await waitFor(() => expect(mocks.getTask.mock.calls.length).toBeGreaterThan(before))
  })

  it('卸载后不再跟着汇报刷新', async () => {
    const h = await mount()
    h.unmount()
    const before = mocks.listTasks.mock.calls.length
    act(() => {
      useGradingCompletionStore.getState().record({
        taskId: 't1',
        taskName: 'x',
        kind: 'exam',
        status: 'review',
        gradedCount: 1,
        failedCount: 0,
        aborted: false,
        published: false,
        heldBack: false,
        attention: { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 },
      })
    })
    expect(mocks.listTasks.mock.calls.length).toBe(before)
  })
})
