// batch 138 — computeExamAverage 未排除「总分」科目
// batch90 修复了 analyzeSubjects/buildTrendData/computeExamClassAverage,
// 唯独此函数漏网:语文80+数学60+总分140 → 卡片"平均分"显示 93.3 而非 70。
// ExamGradeCards 消费,总分重复计入拉高均分。

import { describe, expect, it } from 'vitest'
import { computeExamAverage } from '../../../src/renderer/lib/academics/metrics'
import { TOTAL_SUBJECT_ID } from '../../../src/shared/academic-totals'
import type { GradeRecord } from '../../../src/shared/types'

function grade(subjectId: string, score: number | null): GradeRecord {
  return { studentName: '张三', examId: 'ex', subjectId, score } as GradeRecord
}

describe('computeExamAverage — 总分排除', () => {
  it('总分科目不计入均分(缺陷形态: 93.3 而非 70)', () => {
    const grades = [grade('chinese', 80), grade('math', 60), grade(TOTAL_SUBJECT_ID, 140)]
    expect(computeExamAverage(grades)).toBe(70)
  })

  it('仅总分记录时无真实单科,按除零语义返回 NaN(调用方 UI 有守卫)', () => {
    expect(Number.isNaN(computeExamAverage([grade(TOTAL_SUBJECT_ID, 140)]))).toBe(true)
  })

  it('真实单科照常(回归锚)', () => {
    expect(computeExamAverage([grade('chinese', 80), grade('math', 60)])).toBe(70)
  })

  it('null 分数不计入(回归锚)', () => {
    expect(computeExamAverage([grade('chinese', 80), grade('math', null)])).toBe(80)
  })

  it('空数组返回 0(回归锚)', () => {
    expect(computeExamAverage([])).toBe(0)
  })
})