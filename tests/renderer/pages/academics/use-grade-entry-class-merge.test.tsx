// =============================================================
// useGradeEntry — 单科保存后全班表不得被单人数据清空
// 复现: 单科模式经 getClassGrades 显示全班分数 → 保存 →
// onSaved(reloadGrades) 只拉选中学生 → currentGrades 变化触发 effect,
// buildSingleScores 用单人数据整体重建 singleScores → 其他学生单元格清空。
// 期望: 合并保留其他学生(新数据优先),而非整体替换。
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

const classGradesData: Record<string, GradeRecord[]> = {
  张三: [makeGrade({ studentName: '张三', examId: 'e1', subjectId: 'chinese', score: 90 })],
  李四: [makeGrade({ studentName: '李四', examId: 'e1', subjectId: 'chinese', score: 80 })],
}

// 稳定引用: 真实页面 students 来自 store 选择器,身份稳定;
// 若每次渲染新建数组,loadClassGrades 会反复重建并重拉全班数据,
// 偶然掩蔽「单人数据整体重建」缺陷,测试将假绿。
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

function setup(currentGrades: GradeRecord[]) {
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
    { initialProps: { grades: currentGrades } },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getClassGrades.mockResolvedValue({ success: true, data: classGradesData })
})

describe('单科保存后全班表保持', () => {
  it('currentGrades 变为单人数据后,其他学生分数不被清空', async () => {
    const { result, rerender } = setup([])
    act(() => {
      result.current.setSelectedExamId('e1')
      result.current.setSelectedSubjectId('chinese')
    })
    // 全班数据经 getClassGrades 到达
    await waitFor(() => {
      expect(result.current.singleScores['李四']?.score).toBe('80')
    })
    expect(result.current.singleScores['张三']?.score).toBe('90')

    // 保存后 onSaved 只重拉选中学生 → currentGrades 仅含张三
    rerender({
      grades: [makeGrade({ studentName: '张三', examId: 'e1', subjectId: 'chinese', score: 95 })],
    })
    await waitFor(() => {
      expect(result.current.singleScores['张三']?.score).toBe('95')
    })
    // 李四的分数必须保留(合并而非整体替换)
    expect(result.current.singleScores['李四']?.score).toBe('80')
  })
})