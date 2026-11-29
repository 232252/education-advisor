// =============================================================
// batch 255 — useDashboardAcademicData:目录与班级成绩的失败信封要进 errors
//
// 缺陷形态:考试列表 / 配置经旧 unwrapApiData、班级成绩经 `res.success && res.data ? … : {}`,
// 失败信封全落成空数据 —— 成绩视图显示空排行、空均分,errors 里却没有对应的 key。
// =============================================================

import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listExams: vi.fn(),
  getConfig: vi.fn(),
  getClassGrades: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    academic: {
      listExams: mocks.listExams,
      getConfig: mocks.getConfig,
      getClassGrades: mocks.getClassGrades,
    },
  }),
}))

import { useDashboardAcademicData } from '../../../../src/renderer/pages/Dashboard/hooks/useDashboardAcademicData'

const exams = [{ id: 'e1', name: '期中', date: '2026-01-01', subjects: ['math'] }] as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listExams.mockResolvedValue({ success: true, data: exams })
  mocks.getConfig.mockResolvedValue({
    success: true,
    data: { subjects: [{ id: 'math', name: '数学', fullMark: 100 }] },
  })
  mocks.getClassGrades.mockResolvedValue({ success: true, data: {} })
})

describe('useDashboardAcademicData — 失败信封进 errors', () => {
  it('考试列表回失败信封 → errors.exams;目录照常落定(不是一直转圈)', async () => {
    mocks.listExams.mockResolvedValue({ success: false, error: 'db locked' })
    const { result } = renderHook(() =>
      useDashboardAcademicData({ enabled: true, studentNames: ['张三'] }),
    )
    await waitFor(() => expect(result.current.catalogReady).toBe(true))
    expect(result.current.errors.exams?.message).toContain('db locked')
    expect(result.current.exams).toEqual([])
  })

  it('班级成绩回失败信封 → errors.classGrades;gradesReady 落定', async () => {
    mocks.getClassGrades.mockResolvedValue({ success: false, error: 'names invalid' })
    const { result } = renderHook(() =>
      useDashboardAcademicData({ enabled: true, studentNames: ['张三'] }),
    )
    // examId 落定前 gradesEnabled 为 false,gradesReady 一开始就是 true —— 先等真的发起了请求
    await waitFor(() => expect(mocks.getClassGrades).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.errors.classGrades?.message).toContain('names invalid'))
    expect(result.current.gradesReady).toBe(true)
    expect(result.current.classGrades).toEqual({})
  })

  it('全部成功 → errors 为空', async () => {
    const { result } = renderHook(() =>
      useDashboardAcademicData({ enabled: true, studentNames: ['张三'] }),
    )
    await waitFor(() => expect(mocks.getClassGrades).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.gradesLoading).toBe(false))
    expect(result.current.errors).toEqual({})
    expect(result.current.gradesReady).toBe(true)
  })
})
