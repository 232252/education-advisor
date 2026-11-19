// batch 133 — paperMarkScoreRows 复核结构守卫漏网(batch132 同族未修尽)
// questions 无可选链:review:{} 时 [q.id] TypeError;comment:123 时
// .trim() TypeError。直调打印/汇总纯函数(overlay-layout/GradingMarksDocument)
// 崩溃。getTask 归一只补容器不查元素类型。

import { describe, expect, it } from 'vitest'
import { paperMarkScoreRows } from '../../src/shared/grading-helpers'
import type { GradingPaper, RubricQuestion } from '../../src/shared/types'

const RUBRIC: RubricQuestion[] = [
  { id: 'q1', title: '题一', fullMark: 10, order: 1 },
]

function paper(review: unknown): Pick<GradingPaper, 'ai' | 'review'> {
  return {
    ai: {
      questions: [{ questionId: 'q1', score: 8, comment: '良好' }],
      totalScore: 8,
    },
    review,
  } as never
}

describe('paperMarkScoreRows — 损坏复核结构', () => {
  it('review:{} 缺 questions 不抛(缺陷形态: TypeError)', () => {
    expect(() => paperMarkScoreRows(paper({}), RUBRIC)).not.toThrow()
    const rows = paperMarkScoreRows(paper({}), RUBRIC)
    expect(rows[0]?.score).toBe(8)
  })

  it('questions:{q1:null} 不抛', () => {
    expect(() => paperMarkScoreRows(paper({ questions: { q1: null } }), RUBRIC)).not.toThrow()
  })

  it('comment:123 非字符串不抛(缺陷形态: .trim TypeError)', () => {
    expect(() =>
      paperMarkScoreRows(paper({ questions: { q1: { score: 9, comment: 123 } } }), RUBRIC),
    ).not.toThrow()
    const rows = paperMarkScoreRows(paper({ questions: { q1: { score: 9, comment: 123 } } }), RUBRIC)
    expect(rows[0]?.score).toBe(9)
    expect(typeof rows[0]?.comment).toBe('string')
  })

  it('合法复核照常(回归锚)', () => {
    const rows = paperMarkScoreRows(
      paper({ questions: { q1: { score: 9, comment: '优秀' } } }),
      RUBRIC,
    )
    expect(rows[0]?.score).toBe(9)
    expect(rows[0]?.comment).toBe('优秀')
  })
})