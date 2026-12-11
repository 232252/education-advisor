// =============================================================
// read_image — 手机原图 (HEIC) 与扫描件 (TIFF) 也看得了 (ADR 0026 第 5 条)
// 缺陷形态: 对话里让 AI「看看这张卷子」, 给的是 iPhone 原图或扫描仪 TIFF 时报「不支持的图片格式」。
// 契约: HEIC / TIFF 先转成 JPEG 再看 (与试卷导入同一个转换入口), 按入模口径降采样;
// 多页 TIFF 只看第 1 页并在文字里说明一共几页; 解不开的报带文件名的中文错误。
// 夹具是自制小图: tests/fixtures/heic、tests/fixtures/tiff。
// =============================================================

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { describe, expect, it, vi } from 'vitest'
import { withBuiltHeicWorker } from './helpers/heic-worker-build'
import { tempDir } from './helpers/temp-dir'

vi.mock('../../src/main/services/grading/image-transcode', async (importOriginal) =>
  withBuiltHeicWorker(await importOriginal()),
)

import { readImageTool } from '../../src/main/services/files/image-tools'

type Content = Array<{ type: string; text?: string; data?: string; mimeType?: string }>

async function view(file: string): Promise<{ content: Content; details: Record<string, unknown> }> {
  return (await readImageTool.execute('tc', { path: file }, undefined)) as {
    content: Content
    details: Record<string, unknown>
  }
}

describe('readImageTool — HEIC / TIFF', () => {
  const fixtureBytes = (folder: 'heic' | 'tiff', name: string): Buffer =>
    fs.readFileSync(path.join(import.meta.dirname, '../fixtures', folder, name))

  it('HEIC: 转成 JPEG 给模型看, 长边已按入模口径压过; 文字里说明是转出来的', async () => {
    const dir = tempDir('ea-read-image-')
    const file = path.join(dir, 'IMG_5878.HEIC')
    await fsp.writeFile(file, fixtureBytes('heic', 'quadrant.heic'))
    const { content, details } = await view(file)
    expect(content).toHaveLength(2)
    expect(content[0].text).toContain('IMG_5878.HEIC')
    expect(content[0].text).toContain('转成 JPEG')
    expect(content[0].text).not.toContain('页的 TIFF')
    const image = content[1]
    expect([image.type, image.mimeType]).toEqual(['image', 'image/jpeg'])
    const bitmap = await loadImage(Buffer.from(image.data ?? '', 'base64'))
    expect([bitmap.width, bitmap.height]).toEqual([64, 96])
    expect(details.pages).toBe(1)
  })

  it('多页 TIFF: 只看第 1 页, 文字里说明一共几页', async () => {
    const dir = tempDir('ea-read-image-')
    const file = path.join(dir, '扫描件.tif')
    await fsp.writeFile(file, fixtureBytes('tiff', 'scan-bitonal-g4.tif'))
    const { content, details } = await view(file)
    expect(content[1]?.mimeType).toBe('image/jpeg')
    expect(content[0]?.text).toContain('3 页')
    expect(content[0]?.text).toContain('第 1 页')
    expect(details.pages).toBe(3)
    // 给模型看的确实是第 1 页: 三页的记号依次在左上 / 右上 / 右下, 第 1 页是左上那一块是黑的
    const bitmap = await loadImage(Buffer.from(content[1]?.data ?? '', 'base64'))
    const canvas = createCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    const darkness = (x: number, y: number): number => {
      const [r, g, b] = ctx.getImageData(x, y, 8, 8).data
      return r + g + b
    }
    expect(darkness(4, 4)).toBeLessThan(150)
    expect(darkness(bitmap.width - 12, 4)).toBeGreaterThan(600)
    expect(darkness(bitmap.width - 12, bitmap.height - 12)).toBeGreaterThan(600)
  })

  it('解不开的: 报错带文件名', async () => {
    const dir = tempDir('ea-read-image-')
    const file = path.join(dir, '坏照片.heic')
    await fsp.writeFile(file, 'not an image')
    await expect(view(file)).rejects.toThrow(/^坏照片\.heic：这张 HEIC 解不开/)
  })

  it('HEIC / TIFF 的上限是 25MB (与试卷导入同一个数): 12MB 的扫描件看得了', async () => {
    const sharp = (await import('sharp')).default
    const noise = Buffer.alloc(2000 * 2000 * 3)
    for (let i = 0; i < noise.length; i += 101) noise[i] = (i * 7) & 255
    const big = await sharp(noise, { raw: { width: 2000, height: 2000, channels: 3 } })
      .tiff({ compression: 'none' })
      .toBuffer()
    expect(big.length).toBeGreaterThan(10 * 1024 * 1024)
    const dir = tempDir('ea-read-image-')
    const file = path.join(dir, '大扫描件.tif')
    await fsp.writeFile(file, big)
    const { content, details } = await view(file)
    expect(details.pages).toBe(1)
    const bitmap = await loadImage(Buffer.from(content[1]?.data ?? '', 'base64'))
    expect(Math.max(bitmap.width, bitmap.height)).toBeLessThanOrEqual(1600)
  })

  it('超过上限: 报「图片过大」并写明上限 (扫描件 25MB, 普通图片还是 10MB)', async () => {
    const dir = tempDir('ea-read-image-')
    const tooBigTiff = path.join(dir, '太大.tif')
    await fsp.writeFile(tooBigTiff, Buffer.alloc(26 * 1024 * 1024))
    await expect(view(tooBigTiff)).rejects.toThrow(/图片过大: 26\.0MB \(上限 25MB\)/)
    const tooBigJpg = path.join(dir, '太大.jpg')
    await fsp.writeFile(tooBigJpg, Buffer.alloc(11 * 1024 * 1024))
    await expect(view(tooBigJpg)).rejects.toThrow(/图片过大: 11\.0MB \(上限 10MB\)/)
  })

  it('不支持的类型: 报错里把手机原图与扫描件也列上', async () => {
    const dir = tempDir('ea-read-image-')
    const file = path.join(dir, 'a.xyz')
    await fsp.writeFile(file, 'x')
    await expect(view(file)).rejects.toThrow(
      '不支持的图片格式: .xyz (支持 .png/.jpg/.jpeg/.webp/.bmp/.gif/heic/heif/tif/tiff)',
    )
  })
})
