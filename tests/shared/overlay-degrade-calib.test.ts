// =============================================================
// batch 73 — 套打版式两处缺陷
// ① pickBodyLines 降级链死代码: 首候选(扣分+评语)放不下且 linesAvail>0
//    时直接截断返回,第二候选(丢评语保完整扣分)永远轮不到 — 与文件头
//    "丢评语→截扣分"规范相悖,评语占位挤掉扣分说明。
//    另截断末行追加"…"后宽 maxEm+0.55em,违反"行宽不超栏宽"。
// ② 校准平移/缩放后未重新钳制: dx 可达 ±30mm、scale 90–110%,
//    批注栏右缘/总分可移出纸面或落入硬件死区(<6mm),静默打印丢内容。
//
// 空间构造 noteLineMm = 8pt*0.3528*noteLineHeight。取 noteLineHeight=3.2
// → noteLineMm≈9.03mm;boxY=0.80(h=0.2)→批注中心 0.90*297≈267.3,
// desired≈262.8,页底安全线 285 → spanToNext≈22.2 → linesAvail=1。
// =============================================================

import { describe, expect, it } from 'vitest'
import { type PageQuad, paperSpecById } from '../../src/shared/grading-geometry'
import {
  estimateTextWidthMm,
  layoutOverlayPaper,
  OVERLAY_SAFE,
  type OverlayLayoutInput,
} from '../../src/shared/overlay-layout'
import type { AiGradeResult, GradingPaper, RubricQuestion } from '../../src/shared/types'

const A4 = paperSpecById('a4')

const FULL_QUAD: PageQuad = {
  tl: { x: 0, y: 0 },
  tr: { x: 1000, y: 0 },
  br: { x: 1000, y: 1414 },
  bl: { x: 0, y: 1414 },
  source: 'corner',
  confidence: 0.9,
  imageWidth: 1000,
  imageHeight: 1414,
}

const RUBRIC: RubricQuestion[] = [
  { id: 'q-1', title: '计算', type: 'subjective', fullMark: 12, order: 1 },
]

function aiOf(comment: string, boxY = 0.25): AiGradeResult {
  return {
    questions: [
      {
        questionId: 'q-1',
        score: 9,
        comment,
        // 单条短扣分: 含 "-2 " 前缀共 7 字,在默认栏宽(≈11em)内一行放下
        deductions: [{ points: 2, reason: '单位错' }],
        box: { page: 0, x: 0.05, y: boxY, w: 0.5, h: 0.2 },
      },
    ],
    totalScore: 9,
    model: { provider: 'p', model: 'm' },
    finishedAt: '2026-11-16T00:00:00.000Z',
  } as AiGradeResult
}

function layoutOf(ai: AiGradeResult, extra?: Partial<OverlayLayoutInput>) {
  const paper: GradingPaper = {
    id: 'paper-1',
    studentName: '张三',
    files: [],
    uploadedAt: '2026-11-16T00:00:00.000Z',
    status: 'graded',
    ai,
  }
  return layoutOverlayPaper({
    paper,
    rubric: RUBRIC,
    quads: [FULL_QUAD],
    imageSizes: [{ width: 1000, height: 1414 }],
    spec: A4,
    ...extra,
  })
}

describe('降级链 — 丢评语优先于截断扣分', () => {
  it('空间只够扣分时丢评语保完整扣分,不截断合并文本', () => {
    // linesAvail=1: 扣分 "-2 单位错"(7字)一行放得下;合并长评语>1 行。
    // 正确: 丢评语返回完整扣分(无省略号);缺陷: 截断合并首行+…(评语占位)。
    const longComment = '评语很长'.repeat(12)
    const layout = layoutOf(aiOf(longComment, 0.8), { typography: { noteLineHeight: 3.2 } })
    const n = layout.pages[0]?.notes.find((x) => x.questionId === 'q-1')
    expect(n).toBeDefined()
    const body = n?.lines.join('') ?? ''
    expect(body).toContain('单位错')
    expect(body).not.toContain('…')
    expect(body).not.toContain('评语很长')
  })

  it('所有候选都放不下时截断末行不超栏宽(含省略号)', () => {
    // notePt=24+紧行距: 栏宽≈3.78em,末行"-3 扣分"(3.75em)近满,
    // 追加"…"(0.55em)后 4.3em≈34.3mm 必超 32mm 栏宽;linesAvail=1 走截断。
    // boxY=0.8 → 批注 desired≈262.7,页底 285 → linesAvail=1
    const ai = aiOf('', 0.8)
    ai.questions[0]!.deductions = [{ points: 3, reason: '扣分说明'.repeat(20) }]
    const layout = layoutOf(ai, { typography: { notePt: 24, noteLineHeight: 1.0 } })
    const notes = layout.pages[0]?.notes ?? []
    const allLines = notes.flatMap((n) => n.lines)
    // 须真的走了截断路径(有省略号),否则测试没打中
    expect(allLines.some((l) => l.includes('…'))).toBe(true)
    for (const n of notes) {
      for (const line of n.lines) {
        expect(estimateTextWidthMm(line, n.pt)).toBeLessThanOrEqual(n.widthMm + 0.01)
      }
    }
  })
})

describe('校准后重新钳制 — 痕迹不落纸外/硬件死区', () => {
  it('dx=+30mm: 批注栏右缘与总分右缘不超纸宽-死区', () => {
    const layout = layoutOf(aiOf('审题偏差'), {
      calibration: { dxMm: 30, dyMm: 0, scalePct: 100 },
    })
    const limit = A4.widthMm - OVERLAY_SAFE.hardEdgeMm
    for (const n of layout.pages[0]?.notes ?? []) {
      expect(n.xMm + n.widthMm).toBeLessThanOrEqual(limit + 0.01)
    }
    const total = layout.total
    expect(total).not.toBeNull()
    const totalW =
      estimateTextWidthMm(total!.mainText, total!.mainPt) +
      estimateTextWidthMm(total!.subText, total!.subPt)
    expect(total!.xMm + totalW).toBeLessThanOrEqual(limit + 0.01)
  })

  it('dx=-30mm: 靠左短痕左缘不小于硬件死区', () => {
    // 作答区贴左缘 → 短痕基线 x≈6.2mm,-30 后越出左死区
    const ai = aiOf('审题偏差')
    ai.questions[0]!.box = { page: 0, x: 0.0, y: 0.25, w: 0.02, h: 0.2 }
    const layout = layoutOf(ai, { calibration: { dxMm: -30, dyMm: 0, scalePct: 100 } })
    for (const m of layout.pages[0]?.marks ?? []) {
      expect(m.xMm).toBeGreaterThanOrEqual(OVERLAY_SAFE.hardEdgeMm - 0.01)
    }
  })

  it('dy=+30mm: 靠底短痕不越页底死区', () => {
    // 作答区贴页底(y=0.92)→ 短痕基线 y≈269.6mm,+30 后越出页底死区
    const layout = layoutOf(aiOf('审题偏差', 0.92), {
      calibration: { dxMm: 0, dyMm: 30, scalePct: 100 },
    })
    const bottom = A4.heightMm - OVERLAY_SAFE.hardEdgeMm
    for (const m of layout.pages[0]?.marks ?? []) {
      expect(m.yMm).toBeLessThanOrEqual(bottom + 0.01)
    }
  })

  it('校准越界被钳制时给出警告(教师知情)', () => {
    const layout = layoutOf(aiOf('审题偏差'), {
      calibration: { dxMm: 30, dyMm: 0, scalePct: 100 },
    })
    expect(layout.warnings.some((w) => w.includes('校准') && w.includes('边界'))).toBe(true)
  })

  it('安全方向小幅校准不触发钳制警告,位移原样生效(回归锚)', () => {
    // dx=-5(向左,远离右死区)/dy=+3: 所有元素仍在安全区,不应钳制
    const base = layoutOf(aiOf('审题偏差'))
    const shifted = layoutOf(aiOf('审题偏差'), {
      calibration: { dxMm: -5, dyMm: 3, scalePct: 100 },
    })
    const bm = base.pages[0]?.marks[0]
    const sm = shifted.pages[0]?.marks[0]
    expect(sm?.xMm).toBeCloseTo((bm?.xMm ?? 0) - 5, 3)
    expect(sm?.yMm).toBeCloseTo((bm?.yMm ?? 0) + 3, 3)
    expect(shifted.warnings.some((w) => w.includes('校准'))).toBe(false)
  })
})