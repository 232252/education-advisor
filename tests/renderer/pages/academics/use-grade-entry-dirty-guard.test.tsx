// =============================================================
// batch 47 — 成绩回填不得覆盖教师正在编辑的单元格
// 复现: 单科模式全班表已加载 → 教师改张三 90→95(未保存) →
// 页面刷新使 currentGrades 换引用(值仍是服务端旧 90) →
// 回填 effect 把在途编辑 95 冲回 90,教师输入静默丢失。
// 契约: 与上次回填值不同的单元格视为脏,服务端回填跳过;
//       未编辑的单元格照常接受服务端更新。
// =============================================================

import type { EAAStudent, GradeRecord, SubjectDef } from '@shared/types'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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

const student = (name: string): EAAStudent =>
  ({ name, class_id: 'c1', status: 'Active' }) as EAAStudent

const subjectMap: Record<string, SubjectDef> = {
  chinese: { id: 'chinese', name: '语文', category: 'core', fullMark: 150 },
}
const STABLE_STUDENTS = [student('张三'), student('李四')]
const STABLE_SUBJECTS = Object.values(subjectMap)
const STABLE_EXAMS = [
  {
    id: 'e1',
    name: '期中',
    type: 'midterm',
    date: '2026-04-20',
    semester: '2026春',
    subjects: ['chinese'],
    createdAt: '2026-04-21T00:00:00Z',
  },
]

interface SetupProps {
  grades: GradeRecord[]
  students: EAAStudent[]
}

function setup() {
  return renderHook(
    ({ grades, students }: SetupProps) =>
      useGradeEntry({
        studentName: '张三',
        students,
        subjects: STABLE_SUBJECTS,
        subjectMap,
        exams: STABLE_EXAMS,
        currentGrades: grades,
        onSaved: vi.fn(),
        onExamCreated: vi.fn(),
      }),
    { initialProps: { grades: [] as GradeRecord[], students: STABLE_STUDENTS } },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getClassGrades.mockResolvedValue({
    success: true,
    data: {
      张三: [makeGrade({ studentName: '张三', examId: 'e1', subjectId: 'chinese', score: 90 })],
      李四: [makeGrade({ studentName: '李四', examId: 'e1', subjectId: 'chinese', score: 80 })],
    },
  })
})

describe('成绩回填 — 脏单元格保护', () => {
  it('currentGrades 回填不覆盖在途编辑,未编辑单元格接受服务端更新', async () => {
    const { result, rerender } = setup()
    act(() => {
      result.current.setSelectedExamId('e1')
      result.current.setSelectedSubjectId('chinese')
    })
    await waitFor(() => expect(result.current.singleScores['张三']?.score).toBe('90'))

    // 教师把张三 90 改成 95(未保存)
    act(() => result.current.updateSingleScore('张三', 'score', '95'))
    expect(result.current.singleScores['张三']?.score).toBe('95')

    // 页面刷新: currentGrades 换引用,服务端仍是旧 90
    rerender({
      grades: [makeGrade({ studentName: '张三', examId: 'e1', subjectId: 'chinese', score: 90 })],
      students: STABLE_STUDENTS,
    })
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    // 在途编辑保留
    expect(result.current.singleScores['张三']?.score).toBe('95')
  })

  it('全科模式回填同样不覆盖在途编辑', async () => {
    const { result, rerender } = setup()
    act(() => {
      result.current.setMode('all-subjects')
      result.current.setSelectedExamId('e1')
    })
    // 服务端已有成绩到达(张三 chinese 90)
    rerender({
      grades: [makeGrade({ studentName: '张三', examId: 'e1', subjectId: 'chinese', score: 90 })],
      students: STABLE_STUDENTS,
    })
    await waitFor(() => expect(result.current.allScores['chinese']?.score).toBe('90'))

    // 教师改成 95(未保存)
    act(() => result.current.updateAllScore('chinese', 'score', '95'))

    // 又一次刷新,服务端仍旧 90
    rerender({
      grades: [makeGrade({ studentName: '张三', examId: 'e1', subjectId: 'chinese', score: 90 })],
      students: STABLE_STUDENTS,
    })
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(result.current.allScores['chinese']?.score).toBe('95')
  })

  it('班级成绩重拉不覆盖在途编辑,未编辑学生接受更新', async () => {
    const { result, rerender } = setup()
    act(() => {
      result.current.setSelectedExamId('e1')
      result.current.setSelectedSubjectId('chinese')
    })
    await waitFor(() => expect(result.current.singleScores['李四']?.score).toBe('80'))

    // 教师改张三 90→95
    act(() => result.current.updateSingleScore('张三', 'score', '95'))

    // 服务端: 张三仍旧 90,李四更新为 85
    mocks.getClassGrades.mockResolvedValue({
      success: true,
      data: {
        张三: [makeGrade({ studentName: '张三', examId: 'e1', subjectId: 'chinese', score: 90 })],
        李四: [makeGrade({ studentName: '李四', examId: 'e1', subjectId: 'chinese', score: 85 })],
      },
    })
    // students 换引用(页面刷新) → loadClassGrades 重建 → 重拉全班
    rerender({ grades: [], students: [student('张三'), student('李四')] })
    await waitFor(() => expect(result.current.singleScores['李四']?.score).toBe('85'))

    // 张三的在途编辑必须保留(班级重拉不得覆盖)
    expect(result.current.singleScores['张三']?.score).toBe('95')
  })
})