// batch 140 — 套打直调路径裸 rubric.find/questions.reduce(batch134/139 漏网)
// paperMarkOverlays 内 rubric.find 用原始 rubric(rows 已过滤但 find 未过滤);
// layoutOverlayPaper 的 paper.ai?.questions.reduce 无容器/元素守卫。
// rubric=[validQ,null](validQ 有 box+分)或 ai.questions:{}/[null] → 打印崩。

import { describe, expect, it } from 'vitest'
import { paperMarkOverlays } from '../../src/shared/grading-helpers'
import { type PageQuad, paperSpecById } from '../../src/shared/grading-geometry'
import { layoutOverlayPaper } from '../../src/shared/overlay-layout'
import type { AiGradeResult, GradingPaper, RubricQuestion } from '../../src/shared/types'

const validQ: RubricQuestion = { id: 'q1', title: '解答题', type: 'subjective', fullMark: 10, order: 1 }
const A4 = paperSpecById('a4')
const FULL_QUAD: PageQuad = {
  tl: { x: 0, y: 0 }, tr: { x: 1000, y: 0 }, br: { x: 1000, y: 1414 }, bl: { x: 0, y: 1414 },
  source: 'corner', confidence: 0.9, imageWidth: 1000, imageHeight: 1414,
}

function paper(ai: unknown): GradingPaper {
  return {
    id: 'paper-1',
    studentName: '张三',
    files: [],
    uploadedAt: '2026-11-16T00:00:00.000Z',
    status: 'graded',
    ai,
    review: {},
  } as unknown as GradingPaper
}

const aiWithBox = {
  questions: [{ questionId: 'q1', score: 8, box: { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.1 } }],
  totalScore: 8,
}

describe('paperMarkOverlays — 混合畸形量规', () => {
  it('rubric=[validQ,null] 不抛(缺陷形态: find 取 null.id TypeError)', () => {
    expect(() => paperMarkOverlays(paper(aiWithBox), [validQ, null] as never)).not.toThrow()
    const overlays = paperMarkOverlays(paper(aiWithBox), [validQ, null] as never)
    expect(overlays.length).toBe(1)
  })
})

describe('layoutOverlayPaper — questions 容器守卫', () => {
  it('ai.questions:{} 不抛(缺陷形态: .reduce TypeError)', () => {
    expect(() =>
      layoutOverlayPaper({
        paper: paper({ questions: {} }),
        rubric: [validQ],
        quads: [FULL_QUAD],
        imageSizes: [{ width: 1000, height: 1414 }],
        spec: A4,
      }),
    ).not.toThrow()
  })

  it('ai.questions:[null] 不抛(缺陷形态: q.box TypeError)', () => {
    expect(() =>
      layoutOverlayPaper({
        paper: paper({ questions: [null] }),
        rubric: [validQ],
        quads: [FULL_QUAD],
        imageSizes: [{ width: 1000, height: 1414 }],
        spec: A4,
      }),
    ).not.toThrow()
  })

  it('rubric=[validQ,null] 套打不抛(find 取 null.id)', () => {
    expect(() =>
      layoutOverlayPaper({
        paper: paper(aiWithBox),
        rubric: [validQ, null] as never,
        quads: [FULL_QUAD],
        imageSizes: [{ width: 1000, height: 1414 }],
        spec: A4,
      }),
    ).not.toThrow()
  })
})