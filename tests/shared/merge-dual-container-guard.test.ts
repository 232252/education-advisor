// batch 139 — mergeDualResults 容器/元素守卫缺失(同族)
// rubric.map(q=>q.id)、secondary.questions.map、primary.questions.map 均裸取。
// 损坏任务 rubric:[null] 或副评 questions:{} 时双评管线崩。
// batch79 测试只锁 NaN 分值。契约: 入口 Array.isArray+元素过滤。

import { describe, expect, it } from 'vitest'
import { mergeDualResults } from '../../src/shared/grading-helpers'
import type { AiGradeResult, RubricQuestion } from '../../src/shared/types'

const validQ: RubricQuestion = { id: 'q1', title: '题一', fullMark: 10, order: 1 }

function ai(questions: unknown): AiGradeResult {
  return { questions, totalScore: 8, model: { provider: 'p', model: 'm' }, finishedAt: '' } as never
}

describe('mergeDualResults — 容器/元素守卫', () => {
  it('rubric:[null] 不抛(缺陷形态: q.id TypeError)', () => {
    const primary = ai([{ questionId: 'q1', score: 8 }])
    const secondary = ai([{ questionId: 'q1', score: 9 }])
    expect(() => mergeDualResults(primary, secondary, [null] as never)).not.toThrow()
  })

  it('secondary.questions:{} 不抛(缺陷形态: .map TypeError)', () => {
    const primary = ai([{ questionId: 'q1', score: 8 }])
    const secondary = ai({})
    expect(() => mergeDualResults(primary, secondary, [validQ])).not.toThrow()
  })

  it('primary.questions:[null] 不抛(缺陷形态: p.score TypeError)', () => {
    const primary = ai([null])
    const secondary = ai([{ questionId: 'q1', score: 9 }])
    expect(() => mergeDualResults(primary, secondary, [validQ])).not.toThrow()
  })

  it('合法双评照常合并(回归锚)', () => {
    const primary = ai([{ questionId: 'q1', score: 8 }])
    const secondary = ai([{ questionId: 'q1', score: 9 }])
    const { merged, disputes } = mergeDualResults(primary, secondary, [validQ])
    expect(merged.questions[0]?.score).toBe(9) // (8+9)/2 四舍五入=9
    expect(disputes).toEqual([])
  })

  it('超阈值记分歧(回归锚)', () => {
    const primary = ai([{ questionId: 'q1', score: 2 }])
    const secondary = ai([{ questionId: 'q1', score: 9 }])
    const { disputes } = mergeDualResults(primary, secondary, [validQ])
    expect(disputes).toContain('q1')
  })
})