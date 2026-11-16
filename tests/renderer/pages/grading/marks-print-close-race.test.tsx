// =============================================================
// batch 73 — useGradingMarksPrint 关闭浮层须作废在途加载
// 缺陷: printPapers 逐卷 await loadPaperImageUrls(可达数秒),期间
// close() 置空 task/views,晚到的 setTask/setViews 把已关闭的浮层
// 连同旧数据"复活"。同链路 useStudentPrintData 已有 reqGenRef 守卫,
// 本钩子漏网。契约: close 后旧响应不得写 task/views/loading。
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  loadPaperImageUrls: vi.fn(),
}))

vi.mock('../../../../src/renderer/pages/Grading/lib/paper-images', () => ({
  loadPaperImageUrls: mocks.loadPaperImageUrls,
}))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: {} }),
}))
vi.mock('../../../../src/renderer/lib/dialog', () => ({ saveAs: vi.fn() }))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useGradingMarksPrint } from '../../../../src/renderer/pages/Grading/hooks/useGradingMarksPrint'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const TASK = { id: 'task-1', name: '第一单元测验' } as never
const PAPER = {
  id: 'p1',
  studentName: '张三',
  files: [{ name: '张三.jpg', path: '/tmp/张三.jpg', storedName: '张三.jpg' }],
  status: 'graded',
  ai: { totalScore: 90, questions: [] },
} as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useGradingMarksPrint — 关闭作废在途加载', () => {
  it('加载挂起时 close → 晚到响应不得复活浮层', async () => {
    const slow = deferred<string[]>()
    mocks.loadPaperImageUrls.mockImplementationOnce(() => slow.promise)

    const { result } = renderHook(() => useGradingMarksPrint())
    act(() => {
      void result.current.printPapers(TASK, [PAPER])
    })
    expect(result.current.loading).toBe(true)

    // 加载期间关闭浮层
    act(() => result.current.close())
    expect(result.current.task).toBeNull()
    expect(result.current.views).toBeNull()

    // 旧响应此刻才返回 — 不得写 task/views
    await act(async () => {
      slow.resolve(['data:image/jpeg;base64,xxx'])
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(result.current.task).toBeNull()
    expect(result.current.views).toBeNull()
    expect(result.current.loading).toBe(false)
  })

  it('两次导出交错: 先发起的慢加载不得覆盖后发起的结果', async () => {
    const slow = deferred<string[]>()
    mocks.loadPaperImageUrls.mockImplementationOnce(() => slow.promise)
    mocks.loadPaperImageUrls.mockResolvedValue(['data:new'])

    const { result } = renderHook(() => useGradingMarksPrint())
    act(() => {
      void result.current.printPapers(TASK, [PAPER])
    })
    // 第二次导出立即完成
    const task2 = { id: 'task-2', name: '第二单元测验' } as never
    await act(async () => {
      await result.current.printPapers(task2, [PAPER])
    })
    expect(result.current.task?.id).toBe('task-2')

    // 第一次的慢响应晚到 — 不得覆盖第二次的结果
    await act(async () => {
      slow.resolve(['data:old'])
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(result.current.task?.id).toBe('task-2')
    expect(result.current.views?.[0]?.imageUrls).toEqual(['data:new'])
  })

  it('正常加载完成照常打开浮层(回归锚)', async () => {
    mocks.loadPaperImageUrls.mockResolvedValue(['data:ok'])
    const { result } = renderHook(() => useGradingMarksPrint())
    await act(async () => {
      await result.current.printPapers(TASK, [PAPER])
    })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.task?.id).toBe('task-1')
    expect(result.current.views?.[0]?.imageUrls).toEqual(['data:ok'])
  })

  it('加载失败给错误提示且不打开浮层(回归锚)', async () => {
    const { toast } = await import('../../../../src/renderer/stores/toastStore')
    mocks.loadPaperImageUrls.mockRejectedValue(new Error('disk gone'))
    const { result } = renderHook(() => useGradingMarksPrint())
    await act(async () => {
      await result.current.printPapers(TASK, [PAPER])
    })
    expect(result.current.task).toBeNull()
    expect(result.current.loading).toBe(false)
    expect(toast.error).toHaveBeenCalled()
  })
})