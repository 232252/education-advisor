// =============================================================
// batch 255 — useGradeEntry:同班成绩拉不下来要出声
//
// 缺陷形态:单科模式切到某场考试时先清空 singleScores,再拉全班成绩;getClassGrades 回失败信封
// (或 reject)时只有 console.warn —— 整班表格看起来像「都还没录」,教师可能重录一遍。
// =============================================================

import type { EAAStudent, GradeRecord, SubjectDef } from '@shared/types'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toastMocks } from '../../helpers/mock-toast'
import { makeGrade } from '../../__fixtures__/make'

const mocks = vi.hoisted(() => ({
  getClassGrades: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    academic: { getClassGrades: mocks.getClassGrades, batchSetGrades: vi.fn() },
    ai: { onStream: vi.fn(() => () => {}), chat: vi.fn() },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { useGradeEntry } from '../../../../src/renderer/pages/Academics/hooks/useGradeEntry'

const students = [
  { name: '张三', class_id: 'c1', status: 'Active' },
  { name: '李四', class_id: 'c1', status: 'Active' },
] as EAAStudent[]
const subjects: SubjectDef[] = [
  { id: 'chinese', name: '语文', category: 'core', fullMark: 150 },
]
const exams = [
  {
    id: 'e1',
    name: '期中',
    type: 'midterm',
    date: '2026-04-20',
    semester: '2026春',
    subjects: ['chinese'],
    createdAt: '2026-04-21T00:00:00Z',
  },
] as never
const grades = [makeGrade({ studentName: '张三', examId: 'e1', subjectId: 'chinese', score: 90 })]

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useGradeEntry — 同班成绩加载失败', () => {
  it('getClassGrades 回失败信封 → 报错并带上原因(不再只是 console.warn)', async () => {
    mocks.getClassGrades.mockResolvedValue({ success: false, error: 'db locked' })
    const { result } = renderHook(() =>
      useGradeEntry({
        studentName: '张三',
        students,
        subjects,
        subjectMap: { chinese: subjects[0] as SubjectDef },
        exams,
        currentGrades: grades as GradeRecord[],
        onSaved: vi.fn(),
        onExamCreated: vi.fn(),
      }),
    )
    // 单科模式下选了考试和科目才会去拉全班成绩
    act(() => {
      result.current.setSelectedExamId('e1')
      result.current.setSelectedSubjectId('chinese')
    })
    await waitFor(() => expect(mocks.getClassGrades).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(toastMocks.error).toHaveBeenCalled())
    const text = String(toastMocks.error.mock.calls[0]?.[0])
    expect(text).toContain('db locked')
    expect(text).toContain('同班成绩加载失败')
  })

  it('getClassGrades reject → 同样报错', async () => {
    mocks.getClassGrades.mockRejectedValue(new Error('bridge down'))
    const { result } = renderHook(() =>
      useGradeEntry({
        studentName: '张三',
        students,
        subjects,
        subjectMap: { chinese: subjects[0] as SubjectDef },
        exams,
        currentGrades: grades as GradeRecord[],
        onSaved: vi.fn(),
        onExamCreated: vi.fn(),
      }),
    )
    act(() => {
      result.current.setSelectedExamId('e1')
      result.current.setSelectedSubjectId('chinese')
    })
    await waitFor(() => expect(toastMocks.error).toHaveBeenCalled())
    expect(String(toastMocks.error.mock.calls[0]?.[0])).toContain('bridge down')
  })
})
