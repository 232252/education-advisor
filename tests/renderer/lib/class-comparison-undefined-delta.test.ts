// batch 139 — summarizeClassComparison 仍用 !== null,undefined 漏网
// batch138 只修了 grade-movement/summarizeSubjects 两处。损坏缓存/旧持久化
// delta 为 undefined 时:计入平均(?? 0 拉低均值、分母虚增)、最值把"未录入"
// 当 0 分学生选出、科目 deltas push undefined → avgDelta NaN。

import { describe, expect, it } from 'vitest'
import { summarizeClassComparison } from '../../../src/renderer/lib/academics/comparison'
import type { StudentComparison } from '../../../src/shared/types/academics'

function student(overrides: Partial<StudentComparison>): StudentComparison {
  return {
    studentName: '张三',
    subjects: [],
    totalScoreA: 100,
    totalScoreB: 110,
    totalScoreDelta: 10,
    conductDelta: null,
    improvedSubjects: 0,
    declinedSubjects: 0,
    unchangedSubjects: 0,
    ...overrides,
  } as StudentComparison
}

describe('summarizeClassComparison — undefined 兼判', () => {
  it('undefined totalScoreDelta 不计入平均(缺陷形态: 分母虚增拉低均值)', () => {
    const summary = summarizeClassComparison([
      student({ studentName: '甲', totalScoreDelta: 10 }),
      student({ studentName: '乙', totalScoreDelta: undefined as never }),
    ])
    // 只有甲有效,平均应为 10 而非 (10+0)/2=5
    expect(summary.avgScoreDelta).toBe(10)
  })

  it('undefined delta 学生不被选为最值(缺陷形态: 未录入当 0 分)', () => {
    const summary = summarizeClassComparison([
      student({ studentName: '甲', totalScoreDelta: -5 }),
      student({ studentName: '乙', totalScoreDelta: undefined as never }),
    ])
    // 退步最多应是甲(-5),而非乙(undefined→0)
    expect(summary.mostDeclinedStudent).toBe('甲')
  })

  it('undefined scoreDelta 科目不入统计(缺陷形态: avgDelta NaN)', () => {
    const summary = summarizeClassComparison([
      student({
        subjects: [
          { subjectId: 'math', subjectName: '数学', scoreA: 80, scoreB: 90, scoreDelta: undefined as never },
        ],
      }),
    ])
    const math = summary.subjectDeltas.find((s) => s.subjectId === 'math')
    // undefined 科目应被排除,不得产出 NaN 平均
    if (math) expect(Number.isNaN(math.avgDelta)).toBe(false)
    else expect(math).toBeUndefined()
  })

  it('合法 delta 照常(回归锚)', () => {
    const summary = summarizeClassComparison([
      student({ studentName: '甲', totalScoreDelta: 10 }),
      student({ studentName: '乙', totalScoreDelta: -4 }),
    ])
    expect(summary.avgScoreDelta).toBe(3)
    expect(summary.mostImprovedStudent).toBe('甲')
    expect(summary.mostDeclinedStudent).toBe('乙')
  })
})