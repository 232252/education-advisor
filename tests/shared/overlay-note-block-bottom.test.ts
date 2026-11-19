// batch 138 — layoutOverlayPaper 批注块底越界验证
// 候选称 bottom=desired+blockHeight 可超 bottomLimit 仅查首行。
// 核实: linesAvail 由 spanToNext 约束(末条=bottomLimit-desired),
// blockHeight=noteLineMm*(1+lines.length) 理论上 ≤ bottomLimit。
// 本测试构造密集落点+长批注验证块底是否越界;若直接绿则候选证伪保留回归锚。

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
  { id: 'q1', title: '题一', type: 'subjective', fullMark: 20, order: 1 },
  { id: 'q2', title: '题二', type: 'subjective', fullMark: 20, order: 2 },
  { id: 'q3', title: '题三', type: 'subjective', fullMark: 20, order: 3 },
]

function paperOf(): GradingPaper {
  const longComment = '这是一段非常长的批注文本用于测试多行批注块是否会超出页底留白区域'.repeat(3)
  return {
    id: 'paper-1',
    studentName: '张三',
    files: [],
    uploadedAt: '2026-11-16T00:00:00.000Z',
    status: 'graded',
    ai: {
      questions: [
        { questionId: 'q1', score: 15, comment: longComment, box: { page: 0, x: 0.05, y: 0.75, w: 0.5, h: 0.05 } },
        { questionId: 'q2', score: 12, comment: longComment, box: { page: 0, x: 0.05, y: 0.82, w: 0.5, h: 0.05 } },
        { questionId: 'q3', score: 10, comment: longComment, box: { page: 0, x: 0.05, y: 0.9, w: 0.5, h: 0.05 } },
      ],
      totalScore: 37,
      model: { provider: 'p', model: 'm' },
      finishedAt: '2026-11-16T00:00:00.000Z',
    } as unknown as AiGradeResult,
  }
}

describe('layoutOverlayPaper — 批注块底边界', () => {
  it('密集落点+长批注块底不超页底留白(或有告警)', () => {
    const layout = layoutOverlayPaper({
      paper: paperOf(),
      rubric: RUBRIC,
      quads: [FULL_QUAD],
      imageSizes: [{ width: 1000, height: 1414 }],
      spec: A4,
    })
    const bottomLimit = A4.heightMm - 12
    for (const page of layout.pages) {
      for (const note of page.notes) {
        const blockBottom = note.yMm + note.lineHeightMm * (1 + note.lines.length)
        // 块底越界须有告警,不得静默裁切
        if (blockBottom > bottomLimit + 0.01) {
          expect(layout.warnings.length).toBeGreaterThan(0)
        }
        expect(blockBottom).toBeLessThanOrEqual(bottomLimit + 0.01)
      }
    }
  })
})