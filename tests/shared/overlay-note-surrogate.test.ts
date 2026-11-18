// =============================================================
// batch 111 — 套打批注截断劈代理对
// pickBodyLines 省略号修剪 last.slice(0,-1) 按 UTF-16 码元回退;
// wrapCjkText 按码点断行,行尾可为 emoji/扩展 CJK,截半产生孤立
// 代理项,打印出乱码字符。契约: 截断后无孤立代理项。
// =============================================================

import { describe, expect, it } from 'vitest'
import { type PageQuad, paperSpecById } from '../../src/shared/grading-geometry'
import { layoutOverlayPaper, type OverlayLayoutInput } from '../../src/shared/overlay-layout'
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

/** 无孤立高/低代理项 */
function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1)
      if (!(n >= 0xdc00 && n <= 0xdfff)) return true
      i++
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true
    }
  }
  return false
}

function layoutWithReason(reason: string) {
  const ai: AiGradeResult = {
    questions: [
      {
        questionId: 'q-1',
        score: 9,
        comment: '',
        deductions: [{ points: 3, reason }],
        box: { page: 0, x: 0.05, y: 0.8, w: 0.5, h: 0.2 },
      },
    ],
    totalScore: 9,
    model: { provider: 'p', model: 'm' },
    finishedAt: '2026-11-18T00:00:00.000Z',
  } as AiGradeResult
  const paper: GradingPaper = {
    id: 'paper-1',
    studentName: '张三',
    files: [],
    uploadedAt: '2026-11-18T00:00:00.000Z',
    status: 'graded',
    ai,
  }
  const input: OverlayLayoutInput = {
    paper,
    rubric: RUBRIC,
    quads: [FULL_QUAD],
    imageSizes: [{ width: 1000, height: 1414 }],
    spec: A4,
    // notePt=24+紧行距 → 栏宽≈3.78em,linesAvail=1 走截断链(同 batch73 构造)
    typography: { notePt: 24, noteLineHeight: 1.0 },
  }
  return layoutOverlayPaper(input)
}

describe('pickBodyLines — 截断不劈代理对', () => {
  it('扣分说明含 emoji 走截断链: 输出无孤立代理项', () => {
    // 长理由迫使截断;emoji 散布使末行高概率落在代理对中间
    const reason = `计算错误${'🎯'.repeat(30)}步骤缺失`
    const layout = layoutWithReason(reason)
    const lines = (layout.pages[0]?.notes ?? []).flatMap((n) => n.lines)
    // 须真的走了截断路径
    expect(lines.some((l) => l.includes('…'))).toBe(true)
    for (const line of lines) {
      expect(hasLoneSurrogate(line)).toBe(false)
    }
  })

  it('扩展 CJK(𠀀)截断: 输出无孤立代理项', () => {
    const reason = `步骤${'𠀀'.repeat(40)}缺失`
    const layout = layoutWithReason(reason)
    const lines = (layout.pages[0]?.notes ?? []).flatMap((n) => n.lines)
    expect(lines.some((l) => l.includes('…'))).toBe(true)
    for (const line of lines) {
      expect(hasLoneSurrogate(line)).toBe(false)
    }
  })

  it('纯 BMP 文本截断行为不变(回归锚)', () => {
    const layout = layoutWithReason('扣分说明'.repeat(20))
    const lines = (layout.pages[0]?.notes ?? []).flatMap((n) => n.lines)
    expect(lines.some((l) => l.includes('…'))).toBe(true)
    for (const line of lines) {
      expect(hasLoneSurrogate(line)).toBe(false)
    }
  })
})
