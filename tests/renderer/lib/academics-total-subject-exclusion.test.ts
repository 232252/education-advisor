// =============================================================
// batch 90 — 学业统计必须排除「总分」科目
// 缺陷: AI 批改发布考试时必带「总分」科目与记录(grading/publish.ts
// 把 TOTAL_SUBJECT_ID 写进 exam.subjects 与 records)。而统计侧
// analyzeSubjects / buildTrendData / computeExamSubjectAvgs /
// computeExamClassAverage(ALL) / scopedRecords(ALL) 均未排除总分,
// 使总分记录与单科记录混在同一口径:
// ① 偏科分析「最强科目」恒为总分(其均分=各科之和,必然大于任何单科),
//    真实最弱科目被挤掉 → 教师据此做的补差判断错误;
// ② 趋势图多出一条量级数倍的「总分」折线,其余科目被压成贴底直线;
// ③ 仪表盘/班级均分的 ALL 口径把总分一起平均 → 及格率、分数段、
//    不及格人数与待关注名单错报。
// 同仓既有口径: comparison.ts / print/grade-sheet.ts 均已排除总分,
// 本批把统计侧对齐(单一来源 isTotalSubjectId)。
// =============================================================

import type { ExamDef, GradeRecord, SubjectDef } from '@shared/types'
import { describe, expect, it } from 'vitest'
import {
  analyzeSubjects,
  buildTrendData,
} from '../../../src/renderer/lib/academics/metrics'
import {
  computeExamClassAverage,
} from '../../../src/renderer/pages/Classes/lib/class-avg-trend'
import {
  computeExamSubjectAvgs,
  computeStudentGradeRows,
} from '../../../src/renderer/pages/Dashboard/dashboard-academic-stats'
import { SUBJECT_FILTER_ALL } from '../../../src/renderer/pages/Dashboard/dashboard-lens'
import type { EAAStudent } from '@shared/types'

const rec = (
  examId: string,
  subjectId: string,
  studentName: string,
  score: number | null,
  fullMark = 100,
): GradeRecord => ({ examId, subjectId, studentName, score, fullMark })

/** 一场 AI 发布形态的考试: 语文/数学 各 100 分 + 总分 200 分 */
const AI_PUBLISHED = [
  rec('e1', 'chinese', '张三', 80),
  rec('e1', 'math', '张三', 60),
  rec('e1', '总分', '张三', 140, 200),
  rec('e1', 'chinese', '李四', 90),
  rec('e1', 'math', '李四', 50),
  rec('e1', '总分', '李四', 140, 200),
]

describe('analyzeSubjects — 偏科分析排除总分', () => {
  it('最强科目不得是「总分」', () => {
    const r = analyzeSubjects(AI_PUBLISHED)
    expect(r.strongest?.subjectId).not.toBe('总分')
    // 语文均分 85 > 数学均分 55 → 最强语文
    expect(r.strongest?.subjectId).toBe('chinese')
    expect(r.strongest?.avg).toBe(85)
  })

  it('最弱科目仍是真实最弱单科(不被总分挤掉)', () => {
    const r = analyzeSubjects(AI_PUBLISHED)
    expect(r.weakest?.subjectId).toBe('math')
    expect(r.weakest?.avg).toBe(55)
  })

  it('all 列表不含总分,只含两个真实单科', () => {
    const r = analyzeSubjects(AI_PUBLISHED)
    expect(r.all.map((s) => s.subjectId)).toEqual(['chinese', 'math'])
  })

  it('total 别名同样排除(口径与 isTotalSubjectId 一致)', () => {
    const r = analyzeSubjects([
      rec('e1', 'chinese', '张三', 80),
      rec('e1', 'total', '张三', 80),
    ])
    expect(r.all.map((s) => s.subjectId)).toEqual(['chinese'])
  })

  it('无总分时行为不变(回归锚)', () => {
    const r = analyzeSubjects([
      rec('e1', 'chinese', '张三', 80),
      rec('e1', 'math', '张三', 60),
    ])
    expect(r.all.map((s) => s.subjectId)).toEqual(['chinese', 'math'])
  })

  it('只有总分记录时不再产出伪最强/最弱科目', () => {
    const r = analyzeSubjects([rec('e1', '总分', '张三', 140, 200)])
    expect(r.strongest).toBeNull()
    expect(r.weakest).toBeNull()
    expect(r.all).toEqual([])
  })
})

describe('buildTrendData — 趋势图不画总分折线', () => {
  const exams = [{ id: 'e1', name: '期中考试', date: '2026-04-01' }] as ExamDef[]

  it('series 不含总分(否则量级数倍压扁其余科目)', () => {
    const data = buildTrendData(exams, { e1: AI_PUBLISHED })
    expect(data).not.toBeNull()
    const names = data?.series.map((s) => s.name) ?? []
    expect(names).not.toContain('总分')
    expect(names.length).toBe(2)
  })

  it('单科数据点保持原值', () => {
    const data = buildTrendData(exams, { e1: AI_PUBLISHED })
    const chinese = data?.series.find((s) => s.data[0] === 80 || s.data[1] === 80)
    expect(chinese).toBeDefined()
  })

  it('无总分时 series 数量不变(回归锚)', () => {
    const data = buildTrendData(exams, {
      e1: [rec('e1', 'chinese', '张三', 80), rec('e1', 'math', '张三', 60)],
    })
    expect(data?.series.length).toBe(2)
  })
})

describe('computeExamSubjectAvgs — 科目均分图排除总分', () => {
  const subjects = [
    { id: 'chinese', name: '语文', category: 'main', fullMark: 100 },
    { id: 'math', name: '数学', category: 'main', fullMark: 100 },
    { id: '总分', name: '总分', category: 'other', fullMark: 200 },
  ] as SubjectDef[]

  it('目录里即使含总分也不产出总分条目', () => {
    const items = computeExamSubjectAvgs(AI_PUBLISHED, subjects)
    expect(items.map((i) => i.id)).not.toContain('总分')
    expect(items.map((i) => i.id).sort()).toEqual(['chinese', 'math'])
  })

  it('单科均分正确(语文 85 / 数学 55)', () => {
    const items = computeExamSubjectAvgs(AI_PUBLISHED, subjects)
    expect(items.find((i) => i.id === 'chinese')?.avg).toBe(85)
    expect(items.find((i) => i.id === 'math')?.avg).toBe(55)
  })
})

/**
 * 各科满分不等的真实形态(语文 100 / 数学 150 / 总分 250)。
 * 总分记录的百分比 = 按满分加权的均值,与单科百分比的「等权均值」不同,
 * 把它混进 ALL 口径会把等权均值拉向加权值 → 及格率/分段随之偏移。
 * (满分全相等时两者恰好相同,会掩盖缺陷,故此处必须用不等满分。)
 */
const UNEVEN_FULLMARK = {
  张三: [
    rec('e1', 'chinese', '张三', 90, 100), // 90%
    rec('e1', 'math', '张三', 30, 150), // 20%
    rec('e1', '总分', '张三', 120, 250), // 48%
  ],
}
/** 等权单科均值 = (90+20)/2 = 55;混入总分后 = (90+20+48)/3 ≈ 52.67 */

describe('computeStudentGradeRows — 全科口径不把总分混进平均', () => {
  const students = [{ name: '张三', entity_id: 's1' }] as EAAStudent[]

  it('全科百分比只按单科等权算(55%,不被总分记录拉偏)', () => {
    const rows = computeStudentGradeRows(students, UNEVEN_FULLMARK, SUBJECT_FILTER_ALL)
    expect(rows[0]?.pct).toBe(55)
  })

  it('仅有总分记录的学生不算「已有单科成绩」', () => {
    const onlyTotal = {
      李四: [rec('e1', '总分', '李四', 120, 250)],
    }
    const rows = computeStudentGradeRows(
      [{ name: '李四', entity_id: 's2' }] as EAAStudent[],
      onlyTotal,
      SUBJECT_FILTER_ALL,
    )
    // 无单科记录 → 不应产出百分比(原实现按总分算出 48% 并计入及格率)
    expect(rows[0]?.pct).toBeNull()
  })

  it('指定单科时行为不变(回归锚)', () => {
    const rows = computeStudentGradeRows(students, UNEVEN_FULLMARK, 'chinese')
    expect(rows[0]?.displayScore).toBe(90)
  })

  it('各科满分相等时 ALL 口径仍与修复前一致(不引入偏移)', () => {
    const equal = {
      张三: [
        rec('e1', 'chinese', '张三', 80),
        rec('e1', 'math', '张三', 60),
        rec('e1', '总分', '张三', 140, 200),
      ],
    }
    const rows = computeStudentGradeRows(students, equal, SUBJECT_FILTER_ALL)
    expect(rows[0]?.pct).toBe(70)
  })
})

describe('computeExamClassAverage — 班级均分 ALL 口径排除总分', () => {
  const gradesByStudent = {
    张三: [
      rec('e1', 'chinese', '张三', 90, 100),
      rec('e1', 'math', '张三', 30, 150),
      rec('e1', '总分', '张三', 120, 250),
    ],
    李四: [
      rec('e1', 'chinese', '李四', 40, 100),
      rec('e1', 'math', '李四', 30, 150),
      rec('e1', '总分', '李四', 70, 250),
    ],
  }

  it('ALL 口径均分基于单科等权(张三55/李四30 → 42.5)', () => {
    const r = computeExamClassAverage(gradesByStudent, SUBJECT_FILTER_ALL)
    expect(r.average).toBe(42.5)
    expect(r.recordedCount).toBe(2)
  })

  it('指定单科口径不变(回归锚)', () => {
    const r = computeExamClassAverage(gradesByStudent, 'chinese')
    expect(r.average).toBe(65)
  })
})
