// batch 136 — grading-helpers 题目数组 null 元素与 deductions/appliedMarks 容器
// batch134 只防了非数组容器;questions:[null] 时 .find(q=>q.questionId)/
// for-of 取 q.questionId/map 均 TypeError;deductions:{}、appliedMarks:{}
// 时 ?? [] 不兜底 .map/.includes TypeError。getTask 归一只查容器不查元素。

import { describe, expect, it } from 'vitest'
import {
  aiResultByQuestion,
  effectiveQuestionScore,
  effectiveTotalScore,
  paperMarkScoreRows,
  reviewPriority,
} from '../../src/shared/grading-helpers'
import type { RubricQuestion } from '../../src/shared/types'

const RUBRIC: RubricQuestion[] = [{ id: 'q1', title: '题一', fullMark: 10, order: 1 }]

describe('grading-helpers — 题目数组 null 元素', () => {
  it('questions:[null] effectiveQuestionScore 不抛(缺陷形态: q.questionId TypeError)', () => {
    const paper = { ai: { questions: [null] } } as never
    expect(() => effectiveQuestionScore(paper, 'q1')).not.toThrow()
    expect(effectiveQuestionScore(paper, 'q1')).toBeNull()
  })

  it('questions:[null] effectiveTotalScore 不抛', () => {
    const paper = { ai: { questions: [null] } } as never
    expect(() => effectiveTotalScore(paper)).not.toThrow()
    expect(effectiveTotalScore(paper)).toBeNull()
  })

  it('questions:[null] aiResultByQuestion 不抛', () => {
    const ai = { questions: [null] } as never
    expect(() => aiResultByQuestion(ai)).not.toThrow()
  })

  it('questions:[null] reviewPriority 不抛(缺陷形态: q.confidence TypeError)', () => {
    const paper = { ai: { questions: [null] } } as never
    expect(() => reviewPriority(paper)).not.toThrow()
    expect(reviewPriority(paper)).toBe(2)
  })

  it('混合 null 与合法题照常求和(回归锚)', () => {
    const paper = {
      ai: { questions: [null, { questionId: 'q1', score: 8 }] },
    } as never
    expect(effectiveQuestionScore(paper, 'q1')).toBe(8)
    expect(effectiveTotalScore(paper)).toBe(8)
  })
})

describe('grading-helpers — deductions/appliedMarks 容器', () => {
  it('deductions:{} paperMarkScoreRows 不抛(缺陷形态: .map TypeError)', () => {
    const paper = {
      ai: { questions: [{ questionId: 'q1', score: 8, deductions: {} }] },
    } as never
    expect(() => paperMarkScoreRows(paper, RUBRIC)).not.toThrow()
    const rows = paperMarkScoreRows(paper, RUBRIC)
    expect(rows[0]?.deductionNotes).toEqual([])
  })

  it('appliedMarks:{} paperMarkScoreRows 不抛(缺陷形态: .includes TypeError)', () => {
    const paper = {
      ai: { questions: [{ questionId: 'q1', score: 8, appliedMarks: {} }] },
    } as never
    expect(() => paperMarkScoreRows(paper, RUBRIC)).not.toThrow()
    const rows = paperMarkScoreRows(paper, RUBRIC)
    expect(rows[0]?.markNotes).toEqual([])
  })

  it('合法 deductions/appliedMarks 照常(回归锚)', () => {
    const paper = {
      ai: {
        questions: [
          {
            questionId: 'q1',
            score: 8,
            appliedMarks: [0],
            deductions: [{ points: 2, note: '单位未换算' }],
          },
        ],
      },
      review: {},
    } as never
    const rubric: RubricQuestion[] = [
      { id: 'q1', title: '题一', fullMark: 10, order: 1, presetMarks: [{ label: '步骤完整', points: 2 }] },
    ]
    const rows = paperMarkScoreRows(paper, rubric)
    expect(rows[0]?.markNotes.length).toBe(1)
    expect(rows[0]?.deductionNotes.length).toBe(1)
  })
})