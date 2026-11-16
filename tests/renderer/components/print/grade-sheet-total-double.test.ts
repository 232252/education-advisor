// =============================================================
// batch 83 — 成绩单/对比总分不得对 AI 发布考试双计(数据正确性)
// grading/publish 发布的考试 subjects 含 '总分' 科目且 records 带总分记录。
// buildGradeSheetRows 逐 subjectIds 求和把总分记录再加一遍 → 打印总分=2×真实;
// compareStudentGrades 同病。契约: 求和排除总分科目(总分/total)。
// =============================================================

import type { EAAStudent, GradeRecord } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { buildGradeSheetRows } from '../../../../src/renderer/components/print/grade-sheet'
import { compareStudentGrades } from '../../../../src/renderer/lib/academics/comparison'

function grade(studentName: string, subjectId: string, score: number): GradeRecord {
  return {
    examId: 'exam-1',
    subjectId,
    studentName,
    score,
    fullMark: 100,
    updatedAt: '2026-08-01T00:00:00Z',
  }
}
const stu = (name: string): Pick<EAAStudent, 'name' | 'class_id'> => ({ name, class_id: 'C1' })

describe('buildGradeSheetRows — 总分科目不双计', () => {
  it("subjectIds 含 '总分' 时总分=部分和(不翻倍)", () => {
    const grades: Record<string, GradeRecord[]> = {
      甲: [grade('甲', 'math', 90), grade('甲', 'chinese', 80), grade('甲', '总分', 170)],
    }
    const rows = buildGradeSheetRows([stu('甲')], grades, ['math', 'chinese', '总分'])
    // 缺陷形态: 90+80+170=340(翻倍)
    expect(rows[0].total).toBe(170)
  })

  it("subjectIds 含 'total' 别名同样不双计", () => {
    const grades: Record<string, GradeRecord[]> = {
      甲: [grade('甲', 'math', 90), grade('甲', 'total', 90)],
    }
    const rows = buildGradeSheetRows([stu('甲')], grades, ['math', 'total'])
    expect(rows[0].total).toBe(90)
  })

  it('普通科目求和不变(回归锚)', () => {
    const grades: Record<string, GradeRecord[]> = {
      甲: [grade('甲', 'math', 90), grade('甲', 'chinese', 80)],
    }
    const rows = buildGradeSheetRows([stu('甲')], grades, ['math', 'chinese'])
    expect(rows[0].total).toBe(170)
  })
})

describe('compareStudentGrades — 总分科目不双计', () => {
  it("含 '总分' 记录时 totalScore=部分和(不翻倍)", () => {
    const a = [grade('甲', 'math', 90), grade('甲', 'chinese', 80), grade('甲', '总分', 170)]
    const b = [grade('甲', 'math', 95), grade('甲', 'chinese', 85), grade('甲', '总分', 180)]
    const cmp = compareStudentGrades(a, b, { math: '数学', chinese: '语文', 总分: '总分' })
    // 缺陷形态: 90+80+170=340
    expect(cmp.totalScoreA).toBe(170)
    expect(cmp.totalScoreB).toBe(180)
  })
})