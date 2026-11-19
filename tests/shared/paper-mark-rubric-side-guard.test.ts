// batch 139 — paperMarkScoreRows/Overlays 量规侧守卫漏网(batch136/137 同族)
// rubric.map 取 q.id(rubric:[null] TypeError)、q.presetMarks ?? []({} 容器
// .filter 崩;[null] 被点选 formatMarkNote 读 m.points 崩)、deductions:[null]
// formatDeductionNote 读 d.points 崩。batch136 只守 review/ai 侧容器,
// batch137 只守 rubricFullMark/ForRubric,打印直调路径这两函数未守。

import { describe, expect, it } from 'vitest'
import { paperMarkOverlays, paperMarkScoreRows } from '../../src/shared/grading-helpers'
import type { RubricQuestion } from '../../src/shared/types'

const validQ: RubricQuestion = { id: 'q1', title: '题一', fullMark: 10, order: 1 }

function paper(ai: unknown) {
  return { ai, review: {} } as never
}

describe('paperMarkScoreRows — 量规侧守卫', () => {
  it('rubric:[null] 不抛(缺陷形态: q.id TypeError)', () => {
    expect(() => paperMarkScoreRows(paper({ questions: [] }), [null] as never)).not.toThrow()
  })

  it('presetMarks:{} 容器不抛(缺陷形态: .filter TypeError)', () => {
    const q = { ...validQ, presetMarks: {} }
    const ai = { questions: [{ questionId: 'q1', score: 8, appliedMarks: [0] }] }
    expect(() => paperMarkScoreRows(paper(ai), [q] as never)).not.toThrow()
  })

  it('presetMarks:[null] 被点选不抛(缺陷形态: formatMarkNote m.points)', () => {
    const q = { ...validQ, presetMarks: [null] }
    const ai = { questions: [{ questionId: 'q1', score: 8, appliedMarks: [0] }] }
    expect(() => paperMarkScoreRows(paper(ai), [q] as never)).not.toThrow()
  })

  it('deductions:[null] 不抛(缺陷形态: formatDeductionNote d.points)', () => {
    const ai = { questions: [{ questionId: 'q1', score: 8, deductions: [null] }] }
    expect(() => paperMarkScoreRows(paper(ai), [validQ])).not.toThrow()
  })

  it('合法量规照常(回归锚)', () => {
    const ai = { questions: [{ questionId: 'q1', score: 8 }] }
    const rows = paperMarkScoreRows(paper(ai), [validQ])
    expect(rows[0]?.score).toBe(8)
  })
})

describe('paperMarkOverlays — 量规侧守卫', () => {
  it('rubric:[null] 不抛', () => {
    const ai = { questions: [{ questionId: 'q1', score: 8, box: { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.1 } }] }
    expect(() => paperMarkOverlays(paper(ai), [null] as never)).not.toThrow()
  })
})