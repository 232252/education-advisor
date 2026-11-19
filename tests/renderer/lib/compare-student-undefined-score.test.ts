// batch 139 — compareStudentGrades 缺考判定 === null 不兼 undefined
// score 为 undefined 的损坏记录绕过 hasNull,?? 0 把未录入当 0 计入总分,
// "缺考→总分 null"契约(types/academics)被破坏。测试仅覆盖显式 null。

import { describe, expect, it } from 'vitest'
import { compareStudentGrades } from '../../../src/renderer/lib/academics/comparison'
import type { GradeRecord } from '../../../src/shared/types'

function grade(subjectId: string, score: number | null | undefined): GradeRecord {
  return { studentName: '张三', examId: 'ex', subjectId, score } as GradeRecord
}

const subjectMap = { chinese: '语文', math: '数学' }

describe('compareStudentGrades — undefined 缺考兼判', () => {
  it('score undefined 记录总分为 null(缺陷形态: 当 0 计入)', () => {
    const gradesA = [grade('chinese', 80), grade('math', undefined)]
    const gradesB = [grade('chinese', 90), grade('math', 70)]
    const r = compareStudentGrades(gradesA, gradesB, subjectMap)
    expect(r.totalScoreA).toBeNull()
  })

  it('显式 null 缺考照常总分 null(回归锚)', () => {
    const gradesA = [grade('chinese', 80), grade('math', null)]
    const gradesB = [grade('chinese', 90), grade('math', 70)]
    const r = compareStudentGrades(gradesA, gradesB, subjectMap)
    expect(r.totalScoreA).toBeNull()
  })

  it('完整分数照常求和(回归锚)', () => {
    const gradesA = [grade('chinese', 80), grade('math', 60)]
    const gradesB = [grade('chinese', 90), grade('math', 70)]
    const r = compareStudentGrades(gradesA, gradesB, subjectMap)
    expect(r.totalScoreA).toBe(140)
    expect(r.totalScoreB).toBe(160)
  })
})