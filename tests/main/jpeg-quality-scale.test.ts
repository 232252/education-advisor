// =============================================================
// batch 28 — 入模/裁剪 JPEG 质量标度
// @napi-rs/canvas toBuffer('image/jpeg', q) 的 q 是 0-100(100 最佳),
// 原代码传 0.85/0.9 ≈ 质量 1(近最差),手写难辨、批改精度受损。
// 契约: 重编码产物体积应与高质量(85/90)参考相当,远大于质量 1 参考。
// 用真实 canvas 编码噪声图(对质量敏感),不 mock。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { createCanvas } from '@napi-rs/canvas'
import { describe, expect, it, vi } from 'vitest'

// identify-papers 导入链触发 logger 的 app.getPath;补桩(保留真实 canvas)
vi.mock('electron', () => ({
  app: { getPath: () => `${fileTmpDir()}/jpeg-quality-test` },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), default: { log: vi.fn() } }))

import { buildHeaderCrop } from '../../src/main/services/grading/identify-papers'
import { toAiJpegBuffer } from '../../src/main/services/grading/media-prep'

/** 确定性噪声图(伪随机,对 JPEG 质量敏感) */
function noisyPng(w: number, h: number): Buffer {
  const canvas = createCanvas(w, h)
  const ctx = canvas.getContext('2d')
  const imgData = ctx.createImageData(w, h)
  let seed = 12345
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  for (let i = 0; i < imgData.data.length; i += 4) {
    const v = Math.floor(rand() * 256)
    imgData.data[i] = v
    imgData.data[i + 1] = Math.floor(rand() * 256)
    imgData.data[i + 2] = Math.floor(rand() * 256)
    imgData.data[i + 3] = 255
  }
  ctx.putImageData(imgData, 0, 0)
  return canvas.toBuffer('image/png')
}

describe('toAiJpegBuffer — JPEG 质量标度(0-100)', () => {
  it('重编码质量≈85: 体积接近 q85 参考,远大于 q1(原 0.85 误标度)', async () => {
    const src = noisyPng(300, 300)
    const out = await toAiJpegBuffer(src, 1600)
    // 同尺寸参考(maxEdge 1600 > 300 不缩放)
    const canvas = createCanvas(300, 300)
    const ctx = canvas.getContext('2d')
    const { loadImage } = await import('@napi-rs/canvas')
    ctx.drawImage(await loadImage(src), 0, 0)
    const q1 = canvas.toBuffer('image/jpeg', 1).length
    const q85 = canvas.toBuffer('image/jpeg', 85).length
    expect(out.length).toBeGreaterThan(q1 * 2)
    expect(out.length).toBeGreaterThan(q85 * 0.5)
    expect(out.length).toBeLessThan(q85 * 1.5)
  })
})

describe('buildHeaderCrop — JPEG 质量标度(0-100)', () => {
  it('页眉裁剪重编码质量≈90: 体积接近 q90 参考,远大于 q1(原 0.9 误标度)', async () => {
    const src = noisyPng(400, 600)
    const out = await buildHeaderCrop(src)
    expect(out).not.toBeNull()
    // 裁剪几何: cropH=floor(600*0.28)=168, scale=min(4,max(1,1400/400))=3.5 → 1400×588
    const { loadImage } = await import('@napi-rs/canvas')
    const img = await loadImage(src)
    const cropH = Math.floor(img.height * 0.28)
    const scale = Math.min(4, Math.max(1, 1400 / img.width))
    const outW = Math.floor(img.width * scale)
    const outH = Math.floor(cropH * scale)
    const canvas = createCanvas(outW, outH)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0, img.width, cropH, 0, 0, outW, outH)
    const q1 = canvas.toBuffer('image/jpeg', 1).length
    const q90 = canvas.toBuffer('image/jpeg', 90).length
    expect((out as Buffer).length).toBeGreaterThan(q1 * 2)
    expect((out as Buffer).length).toBeGreaterThan(q90 * 0.5)
    expect((out as Buffer).length).toBeLessThan(q90 * 1.5)
  })
})