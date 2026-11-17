// =============================================================
// batch 89 — 成绩单必须优先采用已发布的权威总分记录
// 缺陷: buildGradeSheetRows 只逐科求和,AI 发布考试的总分记录被
// 排除后完全弃用 — 某科记录缺失时 total=残缺部分和;仅有总分记录
// 时 total=null 不参与排名。权威总分(教师复核后发布)应优先。
// 契约: 存在总分科目记录时用其分数;无总分记录仍逐科求和。
// =============================================================

import type { EAAStudent, GradeRecord } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { buildGradeSheetRows } from '../../../../src/renderer/components/print/grade-sheet'

function grade(studentName: string, subjectId: string, score: number | null): GradeRecord {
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

describe('buildGradeSheetRows — 权威总分优先', () => {
  it('仅有总分记录时 total=权威总分且参与排名', () => {
    const grades: Record<string, GradeRecord[]> = {
      甲: [grade('甲', '总分', 170)],
      乙: [grade('乙', '总分', 180)],
    }
    const rows = buildGradeSheetRows([stu('甲'), stu('乙')], grades, ['math', 'chinese', '总分'])
    const byName = new Map(rows.map((r) => [r.name, r]))
    expect(byName.get('甲')?.total).toBe(170)
    expect(byName.get('乙')?.total).toBe(180)
    expect(byName.get('乙')?.rank).toBe(1)
    expect(byName.get('甲')?.rank).toBe(2)
  })

  it('部分科目缺失时仍用权威总分而非残缺部分和', () => {
    const grades: Record<string, GradeRecord[]> = {
      甲: [grade('甲', 'math', 90), grade('甲', '总分', 170)],
    }
    const rows = buildGradeSheetRows([stu('甲')], grades, ['math', 'chinese', '总分'])
    // 缺陷形态: chinese 缺失 → total=90(残缺和)
    expect(rows[0].total).toBe(170)
  })

  it('总分记录为 null(缺考)时回退逐科求和', () => {
    const grades: Record<string, GradeRecord[]> = {
      甲: [grade('甲', 'math', 90), grade('甲', 'chinese', 80), grade('甲', '总分', null)],
    }
    const rows = buildGradeSheetRows([stu('甲')], grades, ['math', 'chinese', '总分'])
    expect(rows[0].total).toBe(170)
  })

  it('无总分记录时逐科求和不变(回归锚)', () => {
    const grades: Record<string, GradeRecord[]> = {
      甲: [grade('甲', 'math', 90), grade('甲', 'chinese', 80)],
    }
    const rows = buildGradeSheetRows([stu('甲')], grades, ['math', 'chinese'])
    expect(rows[0].total).toBe(170)
  })

  it('齐全场景权威总分与部分和一致(batch83 回归锚)', () => {
    const grades: Record<string, GradeRecord[]> = {
      甲: [grade('甲', 'math', 90), grade('甲', 'chinese', 80), grade('甲', '总分', 170)],
    }
    const rows = buildGradeSheetRows([stu('甲')], grades, ['math', 'chinese', '总分'])
    expect(rows[0].total).toBe(170)
  })
})
