// =============================================================
// batch 74 — 套打总分须与发布同口径(量规口径,非 AI 自身求和)
// 缺陷: overlay-layout 用 effectiveTotalScore(遍历 paper.ai.questions),
// 而发布/汇总用 effectiveTotalScoreForRubric(遍历量规)。两条真实触发:
//   ① AI 缺某题、教师覆盖补齐(发布门槛支持)→ 打印总分不含覆盖分;
//   ② AI 多输出量规外题(双评合并真实存在)→ 打印总分多算外题分。
// 结果: 学生卷面红笔总分 ≠ 学业系统总分。契约: 打印总分=量规口径。
// =============================================================

import { describe, expect, it } from 'vitest'
import { type PageQuad, paperSpecById } from '../../src/shared/grading-geometry'
import { layoutOverlayPaper } from '../../src/shared/overlay-layout'
import type { AiGradeResult, GradingPaper, RubricQuestion } from '../../src/shared/types'

const A4 = paperSpecById('a4')
const FULL_QUAD: PageQuad = {
  tl: { x: 0, y: 0 }, tr: { x: 1000, y: 0 }, br: { x: 1000, y: 1414 }, bl: { x: 0, y: 1414 },
  source: 'corner', confidence: 0.9, imageWidth: 1000, imageHeight: 1414,
}

const RUBRIC: RubricQuestion[] = [
  { id: 'q-1', title: '选择题', type: 'objective', fullMark: 30, order: 1 },
  { id: 'q-2', title: '解答题', type: 'subjective', fullMark: 20, order: 2 },
]

function layoutOf(ai: AiGradeResult, review?: GradingPaper['review']) {
  const paper: GradingPaper = {
    id: 'paper-1',
    studentName: '张三',
    files: [],
    uploadedAt: '2026-11-16T00:00:00.000Z',
    status: 'graded',
    ai,
    review,
  }
  return layoutOverlayPaper({
    paper,
    rubric: RUBRIC,
    quads: [FULL_QUAD],
    imageSizes: [{ width: 1000, height: 1414 }],
    spec: A4,
  })
}

describe('套打总分 — 量规口径(与发布一致)', () => {
  it('AI 缺 q-2 但教师覆盖补齐 → 总分含覆盖分(43 而非 28)', () => {
    const ai = {
      questions: [{ questionId: 'q-1', score: 28, box: { page: 0, x: 0.05, y: 0.1, w: 0.5, h: 0.1 } }],
      totalScore: 28,
      model: { provider: 'p', model: 'm' },
      finishedAt: '2026-11-16T00:00:00.000Z',
    } as unknown as AiGradeResult
    const review = {
      questions: { 'q-2': { score: 15 } },
      reviewedAt: '2026-11-16T01:00:00.000Z',
    } as GradingPaper['review']
    const layout = layoutOf(ai, review)
    // 量规口径: q-1=28(AI) + q-2=15(覆盖) = 43;AI 口径只算 q-1=28
    expect(layout.total?.mainText).toBe('43')
    expect(layout.total?.subText).toBe('/50')
  })

  it('AI 多输出量规外题 → 总分不含外题分(43 而非 48)', () => {
    const ai = {
      questions: [
        { questionId: 'q-1', score: 28, box: { page: 0, x: 0.05, y: 0.1, w: 0.5, h: 0.1 } },
        { questionId: 'q-2', score: 15, box: { page: 0, x: 0.05, y: 0.3, w: 0.5, h: 0.1 } },
        // 量规外题(双评合并可能产出): 不应计入卷面总分
        { questionId: 'q-extra', score: 5, box: { page: 0, x: 0.05, y: 0.5, w: 0.5, h: 0.1 } },
      ],
      totalScore: 48,
      model: { provider: 'p', model: 'm' },
      finishedAt: '2026-11-16T00:00:00.000Z',
    } as unknown as AiGradeResult
    const layout = layoutOf(ai)
    // 量规口径: q-1=28 + q-2=15 = 43;AI 口径多算 q-extra=5 → 48
    expect(layout.total?.mainText).toBe('43')
  })

  it('全题齐备无覆盖 → 总分=逐题和(回归锚)', () => {
    const ai = {
      questions: [
        { questionId: 'q-1', score: 28, box: { page: 0, x: 0.05, y: 0.1, w: 0.5, h: 0.1 } },
        { questionId: 'q-2', score: 15, box: { page: 0, x: 0.05, y: 0.3, w: 0.5, h: 0.1 } },
      ],
      totalScore: 43,
      model: { provider: 'p', model: 'm' },
      finishedAt: '2026-11-16T00:00:00.000Z',
    } as unknown as AiGradeResult
    const layout = layoutOf(ai)
    expect(layout.total?.mainText).toBe('43')
  })

  it('量规缺题且无覆盖 → 不打总分(回归锚)', () => {
    const ai = {
      questions: [{ questionId: 'q-1', score: 28, box: { page: 0, x: 0.05, y: 0.1, w: 0.5, h: 0.1 } }],
      totalScore: 28,
      model: { provider: 'p', model: 'm' },
      finishedAt: '2026-11-16T00:00:00.000Z',
    } as unknown as AiGradeResult
    const layout = layoutOf(ai)
    expect(layout.total).toBeNull()
  })
})