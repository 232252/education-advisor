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

  // examId 落定前 gradesEnabled 为 false:gradesReady 一开始就是 true、gradesLoading 一开始就是 false。
  // 所以不能「等请求发出」再单独等某个状态 —— 慢调度器下第二次等会撞上两次提交之间的窗口
  // (请求已发出、setLoading(true) 还没提交):那一刻 loading 仍是初始的 false、gradesReady 却已经是
  // false(QUALITY_PLAYBOOK 1.9;CI 的 macOS 上红过,本机 EA_SLOW_SCHEDULER_DELAY_MS=60 六次全红)。
  // 「请求发过 + 没在加载 + 就绪」三条并进同一个 waitFor 才算落定:窗口里第三条不成立,落定后三条都成立。
  const waitForGradesSettled = async (
    result: { current: ReturnType<typeof useDashboardAcademicData> },
    check: (value: ReturnType<typeof useDashboardAcademicData>) => void,
  ) => {
    await waitFor(() => {
      expect(mocks.getClassGrades).toHaveBeenCalledTimes(1)
      const value = result.current
      expect(value.gradesLoading).toBe(false)
      expect(value.gradesReady).toBe(true)
      check(value)
    })
  }

  it('班级成绩回失败信封 → errors.classGrades;gradesReady 落定', async () => {
    mocks.getClassGrades.mockResolvedValue({ success: false, error: 'names invalid' })
    const { result } = renderHook(() =>
      useDashboardAcademicData({ enabled: true, studentNames: ['张三'] }),
    )
    await waitForGradesSettled(result, (value) => {
      expect(value.errors.classGrades?.message).toContain('names invalid')
      expect(value.classGrades).toEqual({})
    })
  })

  it('全部成功 → errors 为空', async () => {
    const { result } = renderHook(() =>
      useDashboardAcademicData({ enabled: true, studentNames: ['张三'] }),
    )
    await waitForGradesSettled(result, (value) => {
      expect(value.errors).toEqual({})
    })
  })
})
