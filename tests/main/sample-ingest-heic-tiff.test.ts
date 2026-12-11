// =============================================================
// 样卷摄取 — HEIC / TIFF 也认 (ADR 0026 第 5 条)
// 缺陷形态: 用 iPhone 拍的样卷 (.heic)、扫描仪出的样卷 (.tif) 在这里报「不支持的样卷格式」;
// zip 里的这类成员被当成杂项跳过。
// 契约: HEIC / TIFF 转成 JPEG 页后按入模口径降采样 (多页 TIFF 逐页出图); 按魔数也认 (扩展名缺失 / 误标时
// 纠正过来); 解不开的报带文件名的中文错误。
// 夹具是自制小图: tests/fixtures/heic、tests/fixtures/tiff。
// =============================================================

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { loadImage } from '@napi-rs/canvas'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { withBuiltHeicWorker } from './helpers/heic-worker-build'
import { tempDir } from './helpers/temp-dir'
import { tinyTiff } from './helpers/tiny-tiff'
import { buildZip } from './helpers/zip-fixture'

vi.mock('../../src/main/services/grading/image-transcode', async (importOriginal) =>
  withBuiltHeicWorker(await importOriginal()),
)

import {
  ingestSampleFiles,
  isImageExt,
  isSampleExt,
  sniffSampleKind,
  type IngestOptions,
} from '../../src/main/services/grading/sample-ingest'

const OPTS: IngestOptions = { maxImages: 20, maxFileBytes: 25 * 1024 * 1024, maxPdfPages: 8 }
const fixtureBytes = (folder: 'heic' | 'tiff', name: string): Buffer =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', folder, name))

/** 解出 base64 JPEG 的长边 (入模前统一降采样到长边 ≤1600) */
async function longEdge(image: { data: string; mimeType: string }): Promise<number> {
  const bitmap = await loadImage(Buffer.from(image.data, 'base64'))
  return Math.max(bitmap.width, bitmap.height)
}

describe('sample-ingest — HEIC / TIFF', () => {
  let src: string
  const write = async (name: string, data: Buffer): Promise<string> => {
    const file = path.join(src, name)
    await fsp.writeFile(file, data)
    return file
  }
  beforeAll(() => {
    src = tempDir('ea-sample-heic-', { scope: 'file' })
  })

  it('HEIC 样卷: 出一张 JPEG, 已按入模口径降采样', async () => {
    const heic = await write('答案卷.heic', fixtureBytes('heic', 'quadrant.heic'))
    const { images, text } = await ingestSampleFiles([heic], OPTS)
    expect(images).toHaveLength(1)
    expect(images[0].mimeType).toBe('image/jpeg')
    expect(await longEdge(images[0])).toBe(96)
    expect(text).toBe('')
  })

  it('多页 TIFF 样卷: 逐页出图', async () => {
    const tiff = await write('答案卷.TIFF', fixtureBytes('tiff', 'multipage-sized.tif'))
    const { images } = await ingestSampleFiles([tiff], OPTS)
    expect(images.map((image) => image.mimeType)).toEqual(['image/jpeg', 'image/jpeg', 'image/jpeg'])
  })

  it('zip 里的 HEIC / TIFF 成员: 不再被当成杂项跳过', async () => {
    const zip = await write(
      '样卷.zip',
      buildZip([
        { name: '卷子.heic', data: fixtureBytes('heic', 'quadrant.heic') },
        { name: '卷子.tif', data: fixtureBytes('tiff', 'scan-bitonal-g4.tif') },
        { name: '说明.md', data: Buffer.from('# 说明') },
      ]),
    )
    const { images, text } = await ingestSampleFiles([zip], OPTS)
    expect(images).toHaveLength(4)
    expect(text).not.toMatch(/未识别/)
    expect(text).toMatch(/说明/)
  })

  it('扩展名清单独独看: HEIC / TIFF 算样卷格式, 但不算「直接能用的图片」', () => {
    for (const ext of ['.heic', '.heif', '.tif', '.tiff']) {
      expect(isSampleExt(ext), ext).toBe(true)
      expect(isImageExt(ext), ext).toBe(false)
    }
  })

  it('魔数也认: HEIF 容器与 TIFF 都认得出要转码 (扩展名缺失 / 误标时靠它纠正)', async () => {
    expect(sniffSampleKind(fixtureBytes('heic', 'quadrant.heic'))).toBe('convertible')
    for (const name of ['multipage-sized.tif', 'scan-bitonal-g4.tif', 'gray16.tif']) {
      expect(sniffSampleKind(fixtureBytes('tiff', name)), name).toBe('convertible')
    }
    // 不受影响: docx / xlsx 是 zip 容器, 不是 TIFF
    expect(sniffSampleKind(Buffer.from('plain text, not an image'))).toBeNull()
    // 大端的 TIFF (另一种字节序) 也认得出
    const bigEndian = tinyTiff({ bigEndian: true })
    expect(sniffSampleKind(bigEndian)).toBe('convertible')
    expect((await ingestSampleFiles([await write('大端.tif', bigEndian)], OPTS)).images).toHaveLength(1)
  })

  it('不支持的样卷格式: 报错里把手机原图与扫描件也列上', async () => {
    const file = await write('a.xyz', Buffer.from('x'))
    await expect(ingestSampleFiles([file], OPTS)).rejects.toThrow(
      '不支持的样卷格式: a.xyz(支持 jpg/png/webp/bmp/heic/tif/pdf/docx/xlsx/xls/csv/md/txt/yaml/zip)',
    )
  })

  it('扩展名误标的 TIFF 与 HEIC (标成了 .txt / .bin): 按魔数纠正, 各走各的解码', async () => {
    const mislabeledTiff = await write('扫描件.txt', fixtureBytes('tiff', 'palette.tif'))
    expect((await ingestSampleFiles([mislabeledTiff], OPTS)).images).toHaveLength(1)
    const mislabeledHeic = await write('照片.bin', fixtureBytes('heic', 'quadrant.heic'))
    expect((await ingestSampleFiles([mislabeledHeic], OPTS)).images).toHaveLength(1)
    // 对照: 真的文本 .txt 还是当文本读
    const text = await write('说明.txt', Buffer.from('就是一段说明文字'))
    expect((await ingestSampleFiles([text], OPTS)).text).toContain('就是一段说明文字')
  })

  it('解不开的: 报错带文件名', async () => {
    const broken = await write('坏照片.heic', Buffer.from('this is not an image at all'))
    await expect(ingestSampleFiles([broken], OPTS)).rejects.toThrow(/^坏照片\.heic：这张 HEIC 解不开/)
  })

  it('真的样卷照片 (canvas 画的 2400×3000) 转成 JPEG 后长边压到 1600', async () => {
    // 用 sharp 造一张大图 TIFF, 验证「转码 → 降采样」整条链
    const sharp = (await import('sharp')).default
    const big = await sharp({ create: { width: 2400, height: 3000, channels: 3, background: '#888' } })
      .tiff({ compression: 'lzw' })
      .toBuffer()
    const tiff = await write('大图.tif', big)
    const { images } = await ingestSampleFiles([tiff], OPTS)
    expect(images).toHaveLength(1)
    expect(await longEdge(images[0])).toBeLessThanOrEqual(1600)
  })
})
