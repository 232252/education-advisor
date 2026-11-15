// =============================================================
// batch 46 — useCompareData 部分失败不得静默沿用旧考试数据
// allSettled 永不 reject → catch 是死代码;信封失败分支既不置
// state 也不提示 → classGradesB 残留上一考试对的数据,
// UI 按新考试对展示旧成绩(串台假数据)。
// 契约: 任一侧失败 → 该侧清空(null) + toast 告警,对比结果为空。
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getClassGrades: vi.fn(),
  getConductEvents: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    academic: { getClassGrades: mocks.getClassGrades },
    eaa: { range: mocks.getConductEvents },
  }),
  getErrorMessage: (_r: unknown, f: string) => f,
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: mocks.toastError, success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useCompareData } from '../../../../src/renderer/pages/Academics/hooks/useCompareData'

const students = [{ name: '张三', class_id: 'G7-1', status: 'Active' }] as never
const subjects = [{ id: 'math', name: '数学' }] as never
const examA = { id: 'exA', name: '期中', date: '2026-01-01', subjects: ['math'] } as never
const examB = { id: 'exB', name: '期末', date: '2026-02-01', subjects: ['math'] } as never
const examC = { id: 'exC', name: '月考', date: '2026-03-01', subjects: ['math'] } as never

const gradesA = { 张三: [{ studentName: '张三', examId: 'exA', subjectId: 'math', score: 90 }] }
const gradesB = { 张三: [{ studentName: '张三', examId: 'exB', subjectId: 'math', score: 80 }] }

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getConductEvents.mockResolvedValue({ success: true, data: { events: [] } })
})

describe('useCompareData — 部分失败清空旧数据', () => {
  it('切换考试对后 B 侧信封失败: 旧 B 数据被清空且有告警,不出对比结果', async () => {
    // 默认组合(最近两场 exB/exC)先成功落地,避免选择过程中 mock 队列错位
    mocks.getClassGrades.mockResolvedValue({ success: true, data: gradesB })
    const { result } = renderHook(() =>
      useCompareData({ students, subjects, exams: [examA, examB, examC] }),
    )
    await flush()
    // 切到 A/B 组合建立旧数据
    mocks.getClassGrades
      .mockResolvedValueOnce({ success: true, data: gradesA })
      .mockResolvedValueOnce({ success: true, data: gradesB })
    act(() => {
      result.current.setExamAId('exA')
      result.current.setExamBId('exB')
    })
    await flush()
    await waitFor(() => expect(result.current.studentComparisons.length).toBeGreaterThan(0))

    // 第二轮: 切到 A/C,C 侧(第二次调用)信封失败
    mocks.getClassGrades
      .mockResolvedValueOnce({ success: true, data: gradesA })
      .mockResolvedValueOnce({ success: false, error: 'db locked' })
    act(() => {
      result.current.setExamBId('exC')
    })
    await flush()

    // 契约: 失败侧清空 → 对比结果为空(不得用旧 B 数据冒充 C)
    expect(result.current.studentComparisons).toEqual([])
    expect(result.current.summary).toBeNull()
    expect(mocks.toastError).toHaveBeenCalled()
    expect(result.current.loading).toBe(false)
  })
})