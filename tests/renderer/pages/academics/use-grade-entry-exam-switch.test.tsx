// =============================================================
// batch 78 — 切换考试须清空录入表(旧考试分数不得保存进新考试)
// 缺陷: depsKey 不含 selectedExamId,考试切换不触发清空;
// mergeKeepingDirty 只合并不清除,新考试无成绩的学生单元格保留旧考试值;
// 保存时统一填新 examId → 旧考试分数(含全班他人分数)静默写入新考试。
// 契约: 切换考试视同科目切换清空录入表与基线。
// =============================================================

import type { EAAStudent, GradeRecord, SubjectDef } from '@shared/types'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeGrade } from '../../__fixtures__/make'

const mocks = vi.hoisted(() => ({
  getClassGrades: vi.fn(),
  batchSetGrades: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    academic: { getClassGrades: mocks.getClassGrades, batchSetGrades: mocks.batchSetGrades },
    ai: { onStream: vi.fn(() => () => {}), chat: vi.fn() },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { useGradeEntry } from '../../../../src/renderer/pages/Academics/hooks/useGradeEntry'

const student = (name: string): EAAStudent =>
  ({ name, class_id: 'c1', status: 'Active' }) as EAAStudent

const subjectMap: Record<string, SubjectDef> = {
  chinese: { id: 'chinese', name: '语文', category: 'core', fullMark: 150 },
}
const STABLE_STUDENTS = [student('张三'), student('李四')]
const STABLE_SUBJECTS = Object.values(subjectMap)
const STABLE_EXAMS = [
  { id: 'e1', name: '期中', type: 'midterm', date: '2026-04-20', semester: '2026春', subjects: ['chinese'], createdAt: '2026-04-21T00:00:00Z' },
  { id: 'e2', name: '期末', type: 'final', date: '2026-06-20', semester: '2026春', subjects: ['chinese'], createdAt: '2026-06-21T00:00:00Z' },
]

function setup() {
  return renderHook(
    ({ grades }: { grades: GradeRecord[] }) =>
      useGradeEntry({
        studentName: '张三',
        students: STABLE_STUDENTS,
        subjects: STABLE_SUBJECTS,
        subjectMap,
        exams: STABLE_EXAMS,
        currentGrades: grades,
        onSaved: vi.fn(),
        onExamCreated: vi.fn(),
      }),
    { initialProps: { grades: [] as GradeRecord[] } },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.batchSetGrades.mockResolvedValue({ success: true })
})

describe('成绩录入 — 切换考试清空', () => {
  it('切到无成绩的新考试: 旧考试全班分数被清空,不保存进新考试', async () => {
    // e1 有全班成绩
    mocks.getClassGrades.mockResolvedValue({
      success: true,
      data: {
        张三: [makeGrade({ studentName: '张三', examId: 'e1', subjectId: 'chinese', score: 90 })],
        李四: [makeGrade({ studentName: '李四', examId: 'e1', subjectId: 'chinese', score: 80 })],
      },
    })
    const { result } = setup()
    act(() => {
      result.current.setSelectedExamId('e1')
      result.current.setSelectedSubjectId('chinese')
    })
    await waitFor(() => expect(result.current.singleScores['李四']?.score).toBe('80'))
    expect(result.current.singleScores['张三']?.score).toBe('90')

    // 切到 e2(无成绩): getClassGrades 返回空
    mocks.getClassGrades.mockResolvedValue({ success: true, data: {} })
    act(() => result.current.setSelectedExamId('e2'))
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    // 旧考试分数必须被清空(不得残留李四 80/张三 90)
    expect(result.current.singleScores['李四']).toBeUndefined()
    expect(result.current.singleScores['张三']).toBeUndefined()

    // 保存: 不得把旧分数写进 e2
    await act(async () => {
      await result.current.handleSaveSingle()
    })
    // 无成绩可保存 → 不调 batchSetGrades(或调用记录不含旧分数)
    const calls = mocks.batchSetGrades.mock.calls
    for (const [records] of calls) {
      for (const r of records as Array<{ studentName: string; examId: string }>) {
        expect(r.examId).not.toBe('e1')
        expect(['张三', '李四']).not.toContain(r.studentName)
      }
    }
  })

  it('切考试后新考试有成绩: 加载新值不残留旧值(回归锚)', async () => {
    mocks.getClassGrades.mockResolvedValue({
      success: true,
      data: { 张三: [makeGrade({ studentName: '张三', examId: 'e1', subjectId: 'chinese', score: 90 })] },
    })
    const { result } = setup()
    act(() => {
      result.current.setSelectedExamId('e1')
      result.current.setSelectedSubjectId('chinese')
    })
    await waitFor(() => expect(result.current.singleScores['张三']?.score).toBe('90'))

    mocks.getClassGrades.mockResolvedValue({
      success: true,
      data: { 张三: [makeGrade({ studentName: '张三', examId: 'e2', subjectId: 'chinese', score: 70 })] },
    })
    act(() => result.current.setSelectedExamId('e2'))
    await waitFor(() => expect(result.current.singleScores['张三']?.score).toBe('70'))
  })
})