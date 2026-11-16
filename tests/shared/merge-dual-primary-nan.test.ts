// =============================================================
// batch 79 — 双评合并须守卫主评非有限分(对称守卫)
// 缺陷: mergeDualResults 只查副评 Number.isFinite(s.score),主评 NaN 时
// Math.abs(NaN - s.score) > tol 恒 false → 不记分歧,avg=NaN,
// totalScore=reduce NaN 落任务 JSON 序列化为 null,复核台/统计读 null。
// 契约: 主评非有限分须记分歧交教师仲裁,合并总分保持有限。
// =============================================================

import { describe, expect, it } from 'vitest'
import { mergeDualResults } from '../../src/shared/grading-helpers'
import type { AiGradeResult, RubricQuestion } from '../../src/shared/types'

const rubric: RubricQuestion[] = [
  { id: 'q-1', title: '一、单选题', fullMark: 30, order: 1 },
  { id: 'q-2', title: '三、计算题', fullMark: 18, order: 2 },
]

function result(scores: Array<{ questionId: string; score: number }>): AiGradeResult {
  return {
    questions: scores,
    totalScore: scores.reduce((s, q) => s + q.score, 0),
    model: { provider: 'a', model: 'A' },
    finishedAt: '2026-01-01T00:00:00Z',
  }
}

describe('mergeDualResults — 主评非有限分守卫', () => {
  it('主评 NaN: 记分歧,合并总分有限(不污染 NaN)', () => {
    const primary = result([
      { questionId: 'q-1', score: Number.NaN },
      { questionId: 'q-2', score: 18 },
    ])
    const secondary = result([
      { questionId: 'q-1', score: 24 },
      { questionId: 'q-2', score: 18 },
    ])
    const { merged, disputes } = mergeDualResults(primary, secondary, rubric)
    expect(disputes).toContain('q-1')
    expect(Number.isFinite(merged.totalScore)).toBe(true)
  })

  it('主评 Infinity: 记分歧,合并总分有限', () => {
    const primary = result([
      { questionId: 'q-1', score: Number.POSITIVE_INFINITY },
      { questionId: 'q-2', score: 18 },
    ])
    const secondary = result([
      { questionId: 'q-1', score: 24 },
      { questionId: 'q-2', score: 18 },
    ])
    const { merged, disputes } = mergeDualResults(primary, secondary, rubric)
    expect(disputes).toContain('q-1')
    expect(Number.isFinite(merged.totalScore)).toBe(true)
  })

  it('正常双评合并行为不变(回归锚)', () => {
    const primary = result([
      { questionId: 'q-1', score: 24 },
      { questionId: 'q-2', score: 18 },
    ])
    const secondary = result([
      { questionId: 'q-1', score: 24 },
      { questionId: 'q-2', score: 9 },
    ])
    const { merged, disputes } = mergeDualResults(primary, secondary, rubric)
    expect(merged.questions[0]?.score).toBe(24)
    expect(merged.questions[1]?.score).toBe(18)
    expect(disputes).toEqual(['q-2'])
    expect(merged.totalScore).toBe(42)
  })

  it('副评非有限分仍照抄主评(回归锚)', () => {
    const primary = result([{ questionId: 'q-1', score: 24 }])
    const secondary = result([{ questionId: 'q-1', score: Number.NaN }])
    const { merged, disputes } = mergeDualResults(primary, secondary, rubric)
    expect(merged.questions[0]?.score).toBe(24)
    expect(disputes).toEqual([])
    expect(merged.totalScore).toBe(24)
  })
})