// batch 133 — layoutOverlayPaper 校准参数非有限值穿透
// calib={...DEFAULT,...input.calibration} 无校验;损坏任务 scalePct:NaN
// → scale!==1 成立进入校准分支,全部坐标 NaN,clamp 对 NaN 原样透传且
// Math.abs(NaN)>0.01 恒 false 零告警静默落打印件;scalePct:null→scale 0
// 全痕迹叠一点。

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
  { id: 'q-1', title: '解答题', type: 'subjective', fullMark: 20, order: 1 },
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
        { questionId: 'q-1', score: 15, box: { page: 0, x: 0.05, y: 0.2, w: 0.5, h: 0.1 } },
      ],
      totalScore: 15,
      model: { provider: 'p', model: 'm' },
      finishedAt: '2026-11-16T00:00:00.000Z',
    } as unknown as AiGradeResult,
  }
}

function layoutWith(calibration: Record<string, unknown>) {
  return layoutOverlayPaper({
    paper: paperOf(),
    rubric: RUBRIC,
    quads: [FULL_QUAD],
    imageSizes: [{ width: 1000, height: 1414 }],
    spec: A4,
    calibration: calibration as never,
  })
}

describe('layoutOverlayPaper — 校准非有限守卫', () => {
  it('scalePct:NaN 坐标仍有限或有告警(缺陷形态: NaN 静默落打印件)', () => {
    const layout = layoutWith({ scalePct: Number.NaN })
    const allMarks = layout.pages.flatMap((p) => p.marks)
    const hasNaN = allMarks.some((m) => !Number.isFinite(m.xMm) || !Number.isFinite(m.yMm))
    expect(hasNaN && layout.warnings.length === 0).toBe(false)
    if (hasNaN) return
    for (const m of allMarks) {
      expect(Number.isFinite(m.xMm)).toBe(true)
      expect(Number.isFinite(m.yMm)).toBe(true)
    }
  })

  it('dxMm:NaN 同样防呆', () => {
    const layout = layoutWith({ dxMm: Number.NaN })
    const allMarks = layout.pages.flatMap((p) => p.marks)
    const hasNaN = allMarks.some((m) => !Number.isFinite(m.xMm) || !Number.isFinite(m.yMm))
    expect(hasNaN && layout.warnings.length === 0).toBe(false)
  })

  it('scalePct:null 不得全痕迹叠一点(缺陷形态: scale 0)', () => {
    const layout = layoutWith({ scalePct: null })
    const allMarks = layout.pages.flatMap((p) => p.marks)
    const hasNaN = allMarks.some((m) => !Number.isFinite(m.xMm) || !Number.isFinite(m.yMm))
    expect(hasNaN && layout.warnings.length === 0).toBe(false)
  })

  it('合法校准照常(回归锚)', () => {
    const layout = layoutWith({ scalePct: 100, dxMm: 0, dyMm: 0 })
    expect(layout.warnings.length).toBe(0)
    const allMarks = layout.pages.flatMap((p) => p.marks)
    for (const m of allMarks) {
      expect(Number.isFinite(m.xMm)).toBe(true)
    }
  })
})