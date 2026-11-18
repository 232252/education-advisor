// batch 126 — effectiveTotalScore 空 questions 返回 0 而非 null
// paper.ai 存在但 questions:[](AI 解析退化产物)时循环不执行返回 0,
// PapersTable 显示"0/满分"、均分把 0 计入 — 空结果卷伪装"已批 0 分"。
// 契约: 无题目可合成 → null(未批完),与"任一题缺分→null"同口径。

import { describe, expect, it } from 'vitest'
import { effectiveTotalScore, effectiveTotalScoreForRubric } from '../../src/shared/grading-helpers'

describe('effectiveTotalScore — 空题目数组', () => {
  it('questions:[] 返回 null(缺陷形态: 0 伪装已批)', () => {
    expect(effectiveTotalScore({ ai: { questions: [], totalScore: 0 } } as never)).toBeNull()
  })

  it('有题目照常求和(回归锚)', () => {
    expect(
      effectiveTotalScore({
        ai: { questions: [{ questionId: 'q1', score: 10 }] },
      } as never),
    ).toBe(10)
  })

  it('任一题缺分仍 null(回归锚)', () => {
    expect(
      effectiveTotalScore({
        ai: { questions: [{ questionId: 'q1', score: 10 }, { questionId: 'q2' }] },
      } as never),
    ).toBeNull()
  })

  it('ForRubric 空量规同样 null(一致性)', () => {
    expect(
      effectiveTotalScoreForRubric({ ai: { questions: [] } } as never, []),
    ).toBeNull()
  })
})