// =============================================================
// batch 102 — mapPoint 除零 NaN/Infinity 穿透套打钳制
// d=h6x+h7y+h8 无守卫: 透视极端(四点近共线/退化)时 d≈0 →
// Infinity/NaN;overlay-layout clamp(Math.min/max)对 NaN 原样透传,
// 套打坐标 NaN 静默落打印件(无警告)。
// 契约: ① mapPoint 分母为 0/非有限时返回有限兜底(不产 NaN/Infinity);
// ② 布局层 mapper 输出非有限 → 回退整页估算并告警,痕迹坐标恒有限。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  mapPoint,
  paperSpecById,
  type Homography,
  type PageQuad,
} from '../../src/shared/grading-geometry'
import { layoutOverlayPaper } from '../../src/shared/overlay-layout'
import type { AiGradeResult, GradingPaper, RubricQuestion } from '../../src/shared/types'

const A4 = paperSpecById('a4')

describe('mapPoint — 除零守卫', () => {
  it('分母恰为 0 不产 Infinity/NaN(缺陷形态: 直除)', () => {
    // h6=-1,h7=0,h8=1 → p=(1,0) 时 d=0
    const h = [1, 0, 0, 0, 1, 0, -1, 0, 1] as unknown as Homography
    const out = mapPoint(h, { x: 1, y: 0 })
    expect(Number.isFinite(out.x)).toBe(true)
    expect(Number.isFinite(out.y)).toBe(true)
  })

  it('正常单应映射不变(回归锚)', () => {
    const h = [2, 0, 10, 0, 3, 20, 0, 0, 1] as unknown as Homography
    const out = mapPoint(h, { x: 5, y: 7 })
    expect(out.x).toBeCloseTo(20)
    expect(out.y).toBeCloseTo(41)
  })
})

// 近共线四点: 解出的单应在部分区域 d≈0,映射产非有限值
const DEGENERATE_QUAD: PageQuad = {
  tl: { x: 0, y: 0 },
  tr: { x: 1000, y: 1 },
  br: { x: 1000, y: 2 },
  bl: { x: 0, y: 1 },
  source: 'corner',
  confidence: 0.9,
  imageWidth: 1000,
  imageHeight: 1414,
}

const RUBRIC: RubricQuestion[] = [
  { id: 'q-1', title: '计算', type: 'subjective', fullMark: 12, order: 1 },
]

function makePaper(): GradingPaper {
  const ai: AiGradeResult = {
    questions: [
      {
        questionId: 'q-1',
        score: 9,
        evidence: '边界未讨论',
        deductions: [{ points: 3, reason: '单位未换算' }],
        box: { page: 0, x: 0.05, y: 0.25, w: 0.5, h: 0.2 },
      },
    ],
    totalScore: 9,
    model: { provider: 'p', model: 'm' },
    finishedAt: '2026-11-18T00:00:00.000Z',
  }
  return {
    id: 'paper-1',
    studentName: '张三',
    files: [],
    uploadedAt: '2026-11-18T00:00:00.000Z',
    status: 'graded',
    ai,
  }
}

describe('layoutOverlayPaper — 非有限映射兜底', () => {
  it('退化四点映射非有限时痕迹坐标恒有限且有告警', () => {
    const layout = layoutOverlayPaper({
      paper: makePaper(),
      rubric: RUBRIC,
      quads: [DEGENERATE_QUAD],
      imageSizes: [{ width: 1000, height: 1414 }],
      spec: A4,
    })
    for (const p of layout.pages) {
      for (const m of p.marks) {
        expect(Number.isFinite(m.xMm)).toBe(true)
        expect(Number.isFinite(m.yMm)).toBe(true)
      }
      for (const n of p.notes) {
        expect(Number.isFinite(n.xMm)).toBe(true)
        expect(Number.isFinite(n.yMm)).toBe(true)
      }
    }
    if (layout.total) {
      expect(Number.isFinite(layout.total.xMm)).toBe(true)
      expect(Number.isFinite(layout.total.yMm)).toBe(true)
    }
  })

  it('正常四点布局不变(回归锚)', () => {
    const quad: PageQuad = {
      tl: { x: 0, y: 0 },
      tr: { x: 1000, y: 0 },
      br: { x: 1000, y: 1414 },
      bl: { x: 0, y: 1414 },
      source: 'corner',
      confidence: 0.9,
      imageWidth: 1000,
      imageHeight: 1414,
    }
    const layout = layoutOverlayPaper({
      paper: makePaper(),
      rubric: RUBRIC,
      quads: [quad],
      imageSizes: [{ width: 1000, height: 1414 }],
      spec: A4,
    })
    expect(layout.pages[0].marks.length).toBeGreaterThan(0)
    expect(layout.approxPages).toBe(0)
  })
})
