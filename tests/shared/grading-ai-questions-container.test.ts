// batch 134 — grading-helpers ai.questions 非数组容器仍崩
// batch132/133 只防了 review 侧;ai:{questions:{}}(truthy 非 null)时
// ?? [] 不兜底,effectiveQuestionScore.find/effectiveTotalScore.length/
// aiResultByQuestion.map 三处 TypeError。listTasks 不归一,直调路径崩。

import { describe, expect, it } from 'vitest'
import {
  aiResultByQuestion,
  effectiveQuestionScore,
  effectiveTotalScore,
} from '../../src/shared/grading-helpers'

describe('grading-helpers — ai.questions 非数组容器', () => {
  it('questions:{} 时 effectiveQuestionScore 返回 null 不抛(缺陷形态: find TypeError)', () => {
    const paper = { ai: { questions: {} } } as never
    expect(() => effectiveQuestionScore(paper, 'q1')).not.toThrow()
    expect(effectiveQuestionScore(paper, 'q1')).toBeNull()
  })

  it('questions:{} 时 effectiveTotalScore 返回 null 不抛(缺陷形态: length TypeError)', () => {
    const paper = { ai: { questions: {} } } as never
    expect(() => effectiveTotalScore(paper)).not.toThrow()
    expect(effectiveTotalScore(paper)).toBeNull()
  })

  it('questions:"str" 时 aiResultByQuestion 返回空 Map 不抛(缺陷形态: map TypeError)', () => {
    const ai = { questions: 'garbage' } as never
    expect(() => aiResultByQuestion(ai)).not.toThrow()
    expect(aiResultByQuestion(ai).size).toBe(0)
  })

  it('questions:null 同样防呆', () => {
    const paper = { ai: { questions: null } } as never
    expect(effectiveTotalScore(paper)).toBeNull()
    expect(effectiveQuestionScore(paper, 'q1')).toBeNull()
  })

  it('合法数组照常(回归锚)', () => {
    const paper = { ai: { questions: [{ questionId: 'q1', score: 8 }] } } as never
    expect(effectiveQuestionScore(paper, 'q1')).toBe(8)
    expect(effectiveTotalScore(paper)).toBe(8)
    expect(aiResultByQuestion(paper.ai).size).toBe(1)
  })
})