// batch 131 — comparison 总分科目混入进退步计数与科目变化图
// batch83 只排除了总分求和侧;summarizeSubjects(subjects) 与 subjectDeltas
// 收集未排除。AI 发布考试必带总分记录,improvedSubjects 重复计一科,
// 科目变化图多出量级数倍的总分柱压扁真实单科(batch90 同型)。

import { describe, expect, it } from 'vitest'
import {
  compareStudentGrades,
  summarizeClassComparison,
} from '../../../src/renderer/lib/academics/comparison'
import { TOTAL_SUBJECT_ID } from '../../../src/shared/academic-totals'
import type { GradeRecord } from '../../../src/shared/types'

function grade(subjectId: string, score: number): GradeRecord {
  return { studentName: '张三', examId: 'ex', subjectId, score } as GradeRecord
}

const subjectMap = { chinese: '语文', math: '数学', [TOTAL_SUBJECT_ID]: '总分' }

describe('compareStudentGrades — 总分不计进退步', () => {
  it('总分进步不得计入 improvedSubjects(缺陷形态: 重复计一科)', () => {
    const gradesA = [grade('chinese', 80), grade('math', 90), grade(TOTAL_SUBJECT_ID, 170)]
    const gradesB = [grade('chinese', 80), grade('math', 90), grade(TOTAL_SUBJECT_ID, 170)]
    const r = compareStudentGrades(gradesA, gradesB, subjectMap)
    // 真实单科全不变,总分也不变 → 进步 0;若总分被计入且变化则误计
    expect(r.improvedSubjects).toBe(0)
    expect(r.unchangedSubjects).toBe(2) // 只算真实单科
  })

  it('总分变化不影响真实单科计数(缺陷形态: 总分柱混入)', () => {
    const gradesA = [grade('chinese', 80), grade(TOTAL_SUBJECT_ID, 80)]
    const gradesB = [grade('chinese', 85), grade(TOTAL_SUBJECT_ID, 85)]
    const r = compareStudentGrades(gradesA, gradesB, subjectMap)
    expect(r.improvedSubjects).toBe(1) // 只有语文
  })
})

describe('summarizeClassComparison — subjectDeltas 排除总分', () => {
  it('总分不进科目变化列表(缺陷形态: 总分柱压扁单科)', () => {
    const gradesA = [grade('chinese', 80), grade(TOTAL_SUBJECT_ID, 80)]
    const gradesB = [grade('chinese', 85), grade(TOTAL_SUBJECT_ID, 85)]
    const student = compareStudentGrades(gradesA, gradesB, subjectMap)
    const summary = summarizeClassComparison([student])
    expect(summary.subjectDeltas.map((s) => s.subjectId)).not.toContain(TOTAL_SUBJECT_ID)
    expect(summary.subjectDeltas.map((s) => s.subjectId)).toContain('chinese')
  })
})