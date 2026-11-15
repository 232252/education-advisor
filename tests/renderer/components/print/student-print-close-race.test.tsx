// =============================================================
// batch 47 — useStudentPrintData 关闭浮层须作废在途请求
// 复现: 打开打印(加载挂起) → 关闭浮层 → 旧响应晚到 setData,
// 已关闭的浮层残留数据;再次打开先渲染上次残留。
// 契约: close 后旧响应不得写 data/loading;重开只显示新数据。
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getGrades: vi.fn(),
  listExams: vi.fn(),
  getConfig: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    academic: {
      getGrades: mocks.getGrades,
      listExams: mocks.listExams,
      getConfig: mocks.getConfig,
    },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useStudentPrintData } from '../../../../src/renderer/components/print/useStudentPrintData'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

const studentA = { name: '张三', class_id: 'c1', status: 'Active' } as never
const studentB = { name: '李四', class_id: 'c1', status: 'Active' } as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listExams.mockResolvedValue({ success: true, data: [] })
  mocks.getConfig.mockResolvedValue({ success: true, data: { subjects: [] } })
})

describe('useStudentPrintData — 关闭作废在途请求', () => {
  it('关闭后旧响应晚到不写 data,重开只显示新学生数据', async () => {
    const slowGrades = deferred<{ success: boolean; data: unknown[] }>()
    mocks.getGrades.mockImplementationOnce(() => slowGrades.promise)

    const { result, rerender } = renderHook(({ s }) => useStudentPrintData(s), {
      initialProps: { s: studentA },
    })
    // 打开张三的打印(加载挂起)
    act(() => {
      void result.current.openPrint()
    })
    expect(result.current.open).toBe(true)
    expect(result.current.loading).toBe(true)

    // 关闭浮层
    act(() => result.current.closePrint())
    expect(result.current.open).toBe(false)
    expect(result.current.data).toBeNull()

    // 旧响应此刻才返回 — 不得写 data / 不得把 loading 弄回 false 之外的状态
    await act(async () => {
      slowGrades.resolve({ success: true, data: [{ studentName: '张三', score: 90 }] })
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(result.current.data).toBeNull()

    // 换学生重开 — 只显示李四的数据,不残留张三
    mocks.getGrades.mockResolvedValueOnce({
      success: true,
      data: [{ studentName: '李四', score: 70 }],
    })
    rerender({ s: studentB })
    act(() => {
      void result.current.openPrint()
    })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.data?.grades).toEqual([{ studentName: '李四', score: 70 }])
  })
})