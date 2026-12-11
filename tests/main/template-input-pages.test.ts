// =============================================================
// 母版标定的输入 → 页 — HEIC / TIFF 也认 (ADR 0026 第 5 条)
// 缺陷形态: 用手机拍的样卷 (.heic)、扫描仪出的样卷 (.tif) 在「套打母版标定」里报「不支持的样卷类型」。
// 契约: HEIC / TIFF 转成 JPEG 页 (多页 TIFF 逐页), 名字的扩展名变成 .jpg; 普通图片与 PDF 的行为不变;
// 不支持的类型照旧报错。
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { withBuiltHeicWorker } from './helpers/heic-worker-build'

vi.mock('../../src/main/services/grading/image-transcode', async (importOriginal) =>
  withBuiltHeicWorker(await importOriginal()),
)

import { templateInputPages } from '../../src/main/services/grading/template-input-pages'

const fixtureBytes = (folder: 'heic' | 'tiff', name: string): Buffer =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', folder, name))

describe('templateInputPages — 母版标定的输入', () => {
  it('HEIC: 转成一张 JPEG 页, 名字变成 .jpg', async () => {
    // 最后一段分隔符用当前平台的 (Linux / macOS 的 path 不认反斜杠, 写死 `C:\卷子\答案卷.HEIC` 只在 Windows 上过)
    const [page] = await templateInputPages(path.join('C:\\卷子', '答案卷.HEIC'), fixtureBytes('heic', 'quadrant.heic'), 8)
    expect(page.mime).toBe('image/jpeg')
    expect(page.name).toBe('答案卷.jpg')
    const meta = await sharp(page.buf).metadata()
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 64, 96])
  })

  it('多页 TIFF: 逐页出图, 按 -pN 起名', async () => {
    const pages = await templateInputPages('答案卷.tif', fixtureBytes('tiff', 'scan-bitonal-g4.tif'), 8)
    expect(pages.map((page) => page.name)).toEqual(['答案卷-p1.jpg', '答案卷-p2.jpg', '答案卷-p3.jpg'])
    expect(pages.every((page) => page.mime === 'image/jpeg' && page.buf.length > 0)).toBe(true)
  })

  it('普通图片原样: 字节不动、MIME 按扩展名', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123456' } })
      .png()
      .toBuffer()
    const [page] = await templateInputPages('/tmp/答案卷.png', png, 8)
    expect(page).toEqual({ buf: png, mime: 'image/png', name: '答案卷.png' })
    expect(page.buf.equals(png)).toBe(true)
  })

  it('不支持的类型: 报错并把支持的格式列全', async () => {
    await expect(templateInputPages('a.gif', Buffer.from('GIF89a'), 8)).rejects.toThrow(
      '不支持的样卷类型 .gif(支持 jpg/jpeg/png/webp/bmp/heic/tif/pdf)',
    )
  })
})
