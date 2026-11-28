// =============================================================
// batch 28 — 透明底图四点检测须填白底
// toAnalysisGray 原未填白底:透明 PNG → 背景 RGBA 全 0 → 灰度全黑,
// largestBrightRegion 找不到纸面(占比<15%)→ CV 恒失败。
// 契约: 透明背景上的黑字应如白纸黑字一样检出纸面四角。
// 用真实 canvas + 真实 quad-cv;测试图是"透明底+黑字"(非黑框,
// 黑框自身可被检出会掩盖缺陷),依赖亮区纸面路径才能区分。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { createCanvas } from '@napi-rs/canvas'
import { describe, expect, it, vi } from 'vitest'

// page-quad-detect 导入链触发 logger 的 app.getPath;补桩(保留真实 canvas/CV)
vi.mock('electron', () => ({
  app: { getPath: () => `${fileTmpDir()}/quad-transparent-test` },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), default: { log: vi.fn() } }))

import { detectQuadFromImage } from '../../src/main/services/grading/page-quad-detect'

/** 透明背景 + 黑色文字(模拟透明底扫描件;无白底、无黑框) */
function transparentTextPng(): Buffer {
  const canvas = createCanvas(400, 560)
  const ctx = canvas.getContext('2d')
  // 不填底 → 背景透明;只画黑字
  ctx.fillStyle = '#000000'
  ctx.font = '28px sans-serif'
  ctx.fillText('数学试卷 姓名 张三', 40, 80)
  ctx.fillText('一、选择题', 40, 160)
  ctx.fillText('1. 下列计算正确的是', 40, 220)
  ctx.fillText('二、计算题', 40, 320)
  return canvas.toBuffer('image/png')
}

describe('detectQuadFromImage — 透明底图填白底', () => {
  it('透明背景黑字: 填白底后高置信检出纸面(原退化 0.4 全图兜底)', async () => {
    const quad = await detectQuadFromImage(transparentTextPng())
    expect(quad).not.toBeNull()
    expect(quad?.imageWidth).toBe(400)
    expect(quad?.imageHeight).toBe(560)
    // 填白底 → 整页亮区 → 纸面角高置信(≥0.55,不升 AI);
    // 原全黑 → 无亮区 → 0.4 全图兜底(低置信,纯 CV 模式坐标不准)
    expect(quad?.confidence).toBeGreaterThanOrEqual(0.55)
  })
})