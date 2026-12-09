// =============================================================
// image-budget — 送模型的图片体积预算(批改链路的统一读图出口)
//
// 缺陷形态: 批改主链路把落库原图(单文件上限 25MB、PDF 栅格化到 3508px)直接
// base64 送模型。多数服务商单图上限 5–20MB,手机原图 / 600dpi 扫描件超限时
// 整份卷 failed,错误还是服务商的英文;低配机器上一张 35MP 的图编成 base64
// 就是几十 MB 字符串。旁路(样卷识别 / 四点定位)早就统一降采样了,唯独批改
// 主链路没有。
// 契约: 只有超过 AI_IMAGE_MAX_BYTES 的图才重编码(长边 ≤ AI_IMAGE_MAX_EDGE 的
// JPEG);没超的原图逐字节原样送 —— 不改正常卷的输入分辨率;重编码失败不阻断。
// =============================================================

import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tempDir } from './helpers/temp-dir'

const mocks = vi.hoisted(() => ({
  paperFilePath: vi.fn(),
  toAiJpegBuffer: vi.fn(),
}))

vi.mock('../../src/main/services/grading/media-prep', () => ({
  toAiJpegBuffer: mocks.toAiJpegBuffer,
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: { paperFilePath: mocks.paperFilePath },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))

import {
  AI_IMAGE_MAX_BYTES,
  AI_IMAGE_MAX_EDGE,
  fitImageForModel,
  loadPaperImageParts,
  overImageBudget,
} from '../../src/main/services/grading/image-budget'
import type { PaperFile } from '../../src/shared/types'

const page = (storedName: string, mime = 'image/jpeg'): PaperFile => ({
  name: storedName,
  storedName,
  mime,
  bytes: 4,
})

describe('overImageBudget', () => {
  it('超过上限才算超;恰好等于上限不算', () => {
    expect(overImageBudget(0)).toBe(false)
    expect(overImageBudget(AI_IMAGE_MAX_BYTES)).toBe(false)
    expect(overImageBudget(AI_IMAGE_MAX_BYTES + 1)).toBe(true)
  })

  it('上限是 4MB: 低于多数服务商的单图上限(最紧的 5MB)', () => {
    expect(AI_IMAGE_MAX_BYTES).toBe(4 * 1024 * 1024)
    expect(AI_IMAGE_MAX_EDGE).toBe(4096)
  })
})

describe('fitImageForModel', () => {
  beforeEach(() => {
    mocks.toAiJpegBuffer.mockReset()
  })

  it('没超预算: 原图原样送,不重编码(mime 也不动)', async () => {
    const buf = Buffer.alloc(1024, 1)
    expect(await fitImageForModel(buf, 'image/png')).toEqual({
      type: 'image',
      data: buf.toString('base64'),
      mimeType: 'image/png',
    })
    expect(mocks.toAiJpegBuffer).not.toHaveBeenCalled()
  })

  it('超预算: 重编码成长边 ≤ 上限的 JPEG', async () => {
    const buf = Buffer.alloc(AI_IMAGE_MAX_BYTES + 1, 7)
    const encoded = Buffer.from('encoded')
    mocks.toAiJpegBuffer.mockResolvedValue(encoded)
    expect(await fitImageForModel(buf, 'image/png')).toEqual({
      type: 'image',
      data: encoded.toString('base64'),
      mimeType: 'image/jpeg',
    })
    expect(mocks.toAiJpegBuffer).toHaveBeenCalledTimes(1)
    expect(mocks.toAiJpegBuffer).toHaveBeenCalledWith(buf, AI_IMAGE_MAX_EDGE)
  })

  it('第一档仍超上限 → 逐级缩小长边,送第一个进预算的那一份', async () => {
    const buf = Buffer.alloc(AI_IMAGE_MAX_BYTES + 100, 7)
    const stillBig = Buffer.alloc(AI_IMAGE_MAX_BYTES + 1, 8)
    const fits = Buffer.alloc(10, 9)
    mocks.toAiJpegBuffer
      .mockResolvedValueOnce(stillBig)
      .mockResolvedValueOnce(fits)
    const out = await fitImageForModel(buf, 'image/jpeg')
    expect(mocks.toAiJpegBuffer.mock.calls.map((c) => c[1])).toEqual([4096, 3072])
    expect(out.data).toBe(fits.toString('base64'))
  })

  it('三级都还超: 送最后一级(最小的)结果,不退回更大的原图', async () => {
    const buf = Buffer.alloc(AI_IMAGE_MAX_BYTES + 100, 7)
    const huge = Buffer.alloc(AI_IMAGE_MAX_BYTES + 1, 8)
    const smallest = Buffer.alloc(AI_IMAGE_MAX_BYTES + 1, 9)
    mocks.toAiJpegBuffer.mockResolvedValueOnce(huge).mockResolvedValueOnce(huge).mockResolvedValueOnce(smallest)
    const out = await fitImageForModel(buf, 'image/jpeg')
    expect(mocks.toAiJpegBuffer.mock.calls.map((c) => c[1])).toEqual([4096, 3072, 2048])
    expect(out.data).toBe(smallest.toString('base64'))
    expect(out.mimeType).toBe('image/jpeg')
  })

  it('重编码失败(损坏的图): 不阻断,原图照送', async () => {
    const buf = Buffer.alloc(AI_IMAGE_MAX_BYTES + 1, 7)
    mocks.toAiJpegBuffer.mockRejectedValue(new Error('bad image'))
    expect(await fitImageForModel(buf, 'image/jpeg')).toEqual({
      type: 'image',
      data: buf.toString('base64'),
      mimeType: 'image/jpeg',
    })
    // 失败后不再逐级重试(同一个坏图换个尺寸还是坏图)
    expect(mocks.toAiJpegBuffer).toHaveBeenCalledTimes(1)
  })
})

describe('loadPaperImageParts — 按存储名读盘并逐页过预算', () => {
  beforeEach(() => {
    mocks.paperFilePath.mockReset()
    mocks.toAiJpegBuffer.mockReset()
  })

  it('每页读盘一次;没超预算的页原样送,保持页序', async () => {
    const dir = tempDir('image-budget-')
    await fsp.writeFile(join(dir, 'a.jpg'), Buffer.from('aaaa'))
    await fsp.writeFile(join(dir, 'b.png'), Buffer.from('bbbb'))
    mocks.paperFilePath.mockImplementation((_taskId: string, stored: string) => join(dir, stored))

    const parts = await loadPaperImageParts('task-1', [page('a.jpg'), page('b.png', 'image/png')])

    expect(mocks.paperFilePath.mock.calls).toEqual([
      ['task-1', 'a.jpg'],
      ['task-1', 'b.png'],
    ])
    expect(parts).toEqual([
      { type: 'image', data: Buffer.from('aaaa').toString('base64'), mimeType: 'image/jpeg' },
      { type: 'image', data: Buffer.from('bbbb').toString('base64'), mimeType: 'image/png' },
    ])
    expect(mocks.toAiJpegBuffer).not.toHaveBeenCalled()
  })

  it('多页里只有超大的那一页被重编码', async () => {
    const dir = tempDir('image-budget-')
    const big = Buffer.alloc(AI_IMAGE_MAX_BYTES + 1, 7)
    await fsp.writeFile(join(dir, 'a.jpg'), Buffer.from('aaaa'))
    await fsp.writeFile(join(dir, 'big.jpg'), big)
    mocks.paperFilePath.mockImplementation((_taskId: string, stored: string) => join(dir, stored))
    mocks.toAiJpegBuffer.mockResolvedValue(Buffer.from('re-encoded'))

    const parts = await loadPaperImageParts('task-1', [page('a.jpg'), page('big.jpg')])

    expect(mocks.toAiJpegBuffer).toHaveBeenCalledTimes(1)
    expect(parts[0]).toEqual({
      type: 'image',
      data: Buffer.from('aaaa').toString('base64'),
      mimeType: 'image/jpeg',
    })
    expect(parts[1]).toEqual({
      type: 'image',
      data: Buffer.from('re-encoded').toString('base64'),
      mimeType: 'image/jpeg',
    })
  })

  it('没有页 → 空数组,不读盘', async () => {
    expect(await loadPaperImageParts('task-1', [])).toEqual([])
    expect(mocks.paperFilePath).not.toHaveBeenCalled()
  })
})
