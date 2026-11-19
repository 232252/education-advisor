// batch 136 — reviewPriority 非数组 questions 容器漏网(batch134 同族)
// (paper.ai?.questions ?? []).filter — questions:{} 时 ?? 不兜底,
// .filter TypeError。TaskDetail 排序直调 → 损坏任务详情页崩溃。

import { describe, expect, it } from 'vitest'
import { reviewPriority } from '../../src/shared/grading-helpers'

describe('reviewPriority — 非数组容器', () => {
  it('questions:{} 返回 2 不抛(缺陷形态: .filter TypeError)', () => {
    const paper = { ai: { questions: {} } } as never
    expect(() => reviewPriority(paper)).not.toThrow()
    expect(reviewPriority(paper)).toBe(2)
  })

  it('questions:"str" 同样防呆', () => {
    const paper = { ai: { questions: 'garbage' } } as never
    expect(reviewPriority(paper)).toBe(2)
  })

  it('questions:null 同样防呆', () => {
    const paper = { ai: { questions: null } } as never
    expect(reviewPriority(paper)).toBe(2)
  })

  it('双评分歧优先级不变(回归锚)', () => {
    const paper = { disputedQuestions: ['q1'], ai: { questions: [] } } as never
    expect(reviewPriority(paper)).toBe(0)
  })

  it('中置信题优先级不变(回归锚)', () => {
    const paper = {
      ai: { questions: [{ questionId: 'q1', confidence: 'medium' }] },
    } as never
    expect(reviewPriority(paper)).toBe(1)
  })

  it('普通卷优先级不变(回归锚)', () => {
    const paper = { ai: { questions: [{ questionId: 'q1', confidence: 'high' }] } } as never
    expect(reviewPriority(paper)).toBe(2)
  })
})