// =============================================================
// batch 67 — useClassGradesAnalytics 单场/对比/趋势仍吞失败信封
// batch48 只修了「全部考试」分支;单场(:124)/对比(:142,146)/
// 趋势(:167)仍 res.success&&res.data?…:{} → 失败显示"无成绩"
// 像数据丢了,errors 恒空。契约: 失败 throw 交 useMultiLoader 记错。
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getClassGrades: vi.fn(),
  listExams: vi.fn(),
  getConfig: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    academic: {
      getClassGrades: mocks.getClassGrades,
      listExams: mocks.listExams,
      getConfig: mocks.getConfig,
    },
  }),
}))

import { useClassGradesAnalytics } from '../../../../src/renderer/pages/Classes/hooks/useClassGradesAnalytics'

const students = [
  { name: '张三', class_id: 'G7-1', status: 'Active' },
  { name: '李四', class_id: 'G7-1', status: 'Active' },
] as never
const exams = [
  { id: 'e1', name: '期中', date: '2026-01-01', subjects: ['math'], classId: 'G7-1' },
  { id: 'e2', name: '期末', date: '2026-02-01', subjects: ['math'], classId: 'G7-1' },
] as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listExams.mockResolvedValue({ success: true, data: exams })
  mocks.getConfig.mockResolvedValue({
    success: true,
    data: { subjects: [{ id: 'math', name: '数学', fullMark: 100 }] },
  })
})

describe('useClassGradesAnalytics — 单场考试失败信封', () => {
  it('选中单场考试 getClassGrades 失败 → errors 记录而非静默空数据', async () => {
    mocks.getClassGrades.mockResolvedValue({ success: false, error: 'db locked' })
    const { result } = renderHook(() =>
      useClassGradesAnalytics({ enabled: true, students, classId: 'G7-1' }),
    )
    await waitFor(() => expect(result.current.catalogReady).toBe(true))
    // 默认选中单场考试(非 ALL);确保选中 e1
    act(() => result.current.setExamId('e1'))
    await waitFor(() => expect(result.current.gradesLoading).toBe(false))
    expect(result.current.errors.classGrades).toBeTruthy()
  })
})

describe('useClassGradesAnalytics — 对比失败信封', () => {
  it('对比考试对之一失败 → errors 记录', async () => {
    mocks.getClassGrades.mockImplementation((_names: string[], examId: string) => {
      if (examId === 'e2') return Promise.resolve({ success: false, error: 'db locked' })
      return Promise.resolve({ success: true, data: {} })
    })
    const { result } = renderHook(() =>
      useClassGradesAnalytics({ enabled: true, students, classId: 'G7-1' }),
    )
    await waitFor(() => expect(result.current.catalogReady).toBe(true))
    act(() => {
      result.current.setExamAId('e1')
      result.current.setExamBId('e2')
    })
    await waitFor(() => expect(result.current.compareLoading).toBe(false))
    const hasError = Boolean(result.current.errors.gradesA || result.current.errors.gradesB)
    expect(hasError).toBe(true)
  })
})