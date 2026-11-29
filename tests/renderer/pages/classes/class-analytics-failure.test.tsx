// =============================================================
// batch 48 — useClassGradesAnalytics 部分失败不得静默当空数据
// 「全部考试」逐场拉取 res.success&&res.data?…:{} 把业务失败
// 当空数据 → 聚合均分/排行用残缺数据渲染且 errors 恒空。
// 契约: 任一场失败 → throw 交 useMultiLoader 记错,errors 非空。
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
import { EXAM_FILTER_ALL } from '../../../../src/renderer/pages/Classes/lib/exam-scope'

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

describe('useClassGradesAnalytics — 全部考试部分失败', () => {
  it('任一场考试信封失败 → errors 记录而非静默空数据', async () => {
    mocks.getClassGrades.mockImplementation((_names: string[], examId: string) => {
      if (examId === 'e2') return Promise.resolve({ success: false, error: 'db locked' })
      return Promise.resolve({
        success: true,
        data: { 张三: [{ studentName: '张三', examId, subjectId: 'math', score: 90 }] },
      })
    })
    const { result } = renderHook(() =>
      useClassGradesAnalytics({ enabled: true, students, classId: 'G7-1' }),
    )
    // 等目录加载完成
    await waitFor(() => expect(result.current.catalogReady).toBe(true))
    // 切到「全部考试」
    act(() => result.current.setExamId(EXAM_FILTER_ALL))
    await waitFor(() => expect(result.current.gradesLoading).toBe(false))

    // 契约: 失败必须可见(errors 非空),不得静默用残缺数据
    expect(result.current.errors.classGrades).toBeTruthy()
  })
})

// batch255:目录(考试列表 / 配置)经旧 unwrapApiData 落成 [] / null —— 考试下拉是空的、
// catalogReady 照常落定、errors 里却没有它,页面还劝人「去建考试」。
describe('useClassGradesAnalytics — 目录加载失败', () => {
  it('考试列表回失败信封 → errors.exams,catalogReady 落定', async () => {
    mocks.listExams.mockResolvedValue({ success: false, error: 'db locked' })
    const { result } = renderHook(() =>
      useClassGradesAnalytics({ enabled: true, students, classId: 'G7-1' }),
    )
    await waitFor(() => expect(result.current.catalogReady).toBe(true))
    expect(result.current.errors.exams?.message).toContain('db locked')
    expect(result.current.exams).toEqual([])
  })

  it('配置回失败信封 → errors.config,科目回落默认目录', async () => {
    mocks.getConfig.mockResolvedValue({ success: false, error: 'config broken' })
    const { result } = renderHook(() =>
      useClassGradesAnalytics({ enabled: true, students, classId: 'G7-1' }),
    )
    await waitFor(() => expect(result.current.catalogReady).toBe(true))
    expect(result.current.errors.config?.message).toContain('config broken')
    expect(result.current.subjects.length).toBeGreaterThan(0)
  })
})