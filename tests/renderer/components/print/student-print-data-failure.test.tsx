// =============================================================
// batch 40 — useStudentPrintData 失败不得伪装成空成绩报告
// Promise.allSettled 永不 reject → catch/toast 为死代码;getGrades
// 失败(信封 false 或 reject)静默降级 grades=[],打印出"无成绩"
// 报告且无提示。契约: 关键数据加载失败 → 可见错误提示。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getGrades: vi.fn(),
  listExams: vi.fn(),
  getConfig: vi.fn(),
  toastError: vi.fn(),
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
  toast: { error: mocks.toastError, success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useStudentPrintData } from '../../../../src/renderer/components/print/useStudentPrintData'

const student = { name: '张三' } as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listExams.mockResolvedValue({ success: true, data: [] })
  mocks.getConfig.mockResolvedValue({ success: true, data: { subjects: [] } })
})

describe('useStudentPrintData — 加载失败提示', () => {
  it('getGrades 信封失败 → 可见错误提示(不静默伪装空报告)', async () => {
    mocks.getGrades.mockResolvedValue({ success: false, error: 'db not ready' })
    const { result } = renderHook(() => useStudentPrintData(student))
    await act(async () => {
      await result.current.openPrint()
    })
    expect(mocks.toastError).toHaveBeenCalled()
  })

  it('getGrades reject → 可见错误提示', async () => {
    mocks.getGrades.mockRejectedValue(new Error('network down'))
    const { result } = renderHook(() => useStudentPrintData(student))
    await act(async () => {
      await result.current.openPrint()
    })
    expect(mocks.toastError).toHaveBeenCalled()
  })

  it('全部成功 → 不告警(回归锚)', async () => {
    mocks.getGrades.mockResolvedValue({ success: true, data: [{ subject: '数学', score: 90 }] })
    const { result } = renderHook(() => useStudentPrintData(student))
    await act(async () => {
      await result.current.openPrint()
    })
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(result.current.data?.grades).toHaveLength(1)
  })
})