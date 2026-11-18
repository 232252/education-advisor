// =============================================================
// batch 41 — useExamGradeSheet 成绩加载失败不得假成功
// getClassGrades 返回 {success:false} 时静默按空成绩处理,setSheet
// 弹出全空成绩单无 toast(打印件误导)。契约: 失败信封 → 可见告警。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getClassGrades: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ academic: { getClassGrades: mocks.getClassGrades } }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: mocks.toastError, success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useExamGradeSheet } from '../../../../src/renderer/pages/Academics/hooks/useExamGradeSheet'

const students = [{ name: '张三', class_id: 'G7-1' }] as never
const exam = { id: 'ex1', name: '期中', subjects: ['数学'], date: '2026-01-01' } as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useExamGradeSheet — 加载失败信封', () => {
  it('getClassGrades resolve {success:false} → 可见告警(不静默弹空成绩单)', async () => {
    mocks.getClassGrades.mockResolvedValue({ success: false, error: 'db not ready' })
    const { result } = renderHook(() => useExamGradeSheet(students, []))
    await act(async () => {
      await result.current.printSheet(exam)
    })
    expect(mocks.toastError).toHaveBeenCalled()
    // batch100: 失败分支只 toast 不 return,继续 setSheet 弹全空成绩单
    // 可被打印(误导打印件)。失败 → 不得产出 sheet。
    expect(result.current.sheet).toBeNull()
    expect(result.current.loading).toBe(false)
  })

  it('getClassGrades 成功 → 不告警(回归锚)', async () => {
    mocks.getClassGrades.mockResolvedValue({ success: true, data: { 张三: [{ subject: '数学', score: 90 }] } })
    const { result } = renderHook(() => useExamGradeSheet(students, []))
    await act(async () => {
      await result.current.printSheet(exam)
    })
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(result.current.sheet).not.toBeNull()
  })
})