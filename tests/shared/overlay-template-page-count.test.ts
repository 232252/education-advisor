// batch 127 — 母版模板页码超出 pageCount,痕迹静默丢失
// pageCount=max(quads.length, imageSizes.length, aiMaxPage+1) 不含
// template.boxes 页码;母版第 2 页有题、学生卷 quads/AI box 仅 1 页时
// 该题循环永远轮不到,无 warning、unplacedMarks 恒 0。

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

function paperOf(): GradingPaper {
  return {
    id: 'paper-1',
    studentName: '张三',
    files: [],
    uploadedAt: '2026-11-16T00:00:00.000Z',
    status: 'graded',
    ai: {
      questions: [
        { questionId: 'q-1', score: 28, box: { page: 0, x: 0.05, y: 0.1, w: 0.5, h: 0.1 } },
        { questionId: 'q-2', score: 15 }, // AI 无 box,靠母版定位
      ],
      totalScore: 43,
      model: { provider: 'p', model: 'm' },
      finishedAt: '2026-11-16T00:00:00.000Z',
    } as unknown as AiGradeResult,
  }
}

describe('layoutOverlayPaper — 母版页码并入 pageCount', () => {
  it('母版第 2 页的题不得静默丢失(缺陷形态: 循环轮不到)', () => {
    const layout = layoutOverlayPaper({
      paper: paperOf(),
      rubric: RUBRIC,
      quads: [FULL_QUAD],
      imageSizes: [{ width: 1000, height: 1414 }],
      spec: A4,
      template: {
        boxes: {
          'q-1': { page: 0, x: 0.05, y: 0.1, w: 0.5, h: 0.1 },
          'q-2': { page: 1, x: 0.05, y: 0.2, w: 0.5, h: 0.1 }, // 第 2 页
        },
        quads: [FULL_QUAD, FULL_QUAD],
      } as never,
    })
    // 第 2 页须存在且含 q-2 痕迹,或至少给出告警 — 不得静默
    const page2 = layout.pages[1]
    const hasQ2Mark = page2?.marks.some((m) => m.text.includes('15/20')) ?? false
    const hasWarning = layout.warnings.some((w) => w.includes('2'))
    expect(hasQ2Mark || hasWarning).toBe(true)
    expect(layout.pages.length).toBeGreaterThanOrEqual(2)
  })

  it('单页母版行为不变(回归锚)', () => {
    const layout = layoutOverlayPaper({
      paper: paperOf(),
      rubric: RUBRIC,
      quads: [FULL_QUAD],
      imageSizes: [{ width: 1000, height: 1414 }],
      spec: A4,
      template: {
        boxes: {
          'q-1': { page: 0, x: 0.05, y: 0.1, w: 0.5, h: 0.1 },
          'q-2': { page: 0, x: 0.05, y: 0.3, w: 0.5, h: 0.1 },
        },
        quads: [FULL_QUAD],
      } as never,
    })
    expect(layout.pages.length).toBe(1)
    expect(layout.total?.mainText).toBe('43')
  })
})