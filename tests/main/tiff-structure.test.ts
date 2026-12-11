// =============================================================
// TIFF 结构检查 — 目录链与每页的数据是不是都在文件里 (ADR 0026 第 4 条)
// 缺陷形态: 没拷完整的扫描件解码库不报错 (悄悄少页 / 半页补成空白)。走解码器的那一组在 tiff-decoder.test.ts,
// 这里单独看这个检查, 专挑仓库夹具里没有的形状 (夹具都是 Pillow 写的同一种: 一页一块数据、不带 JPEGTables)——
// 真实的大扫描件是分块存的。
// 契约: 目录链断在文件里、某一页的数据或它的位置数组伸到文件外面 → true;
// 看不懂的、长度是 0 的空块、成环 → false; 任何输入都不抛错。
// =============================================================

import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { decodeTiffToJpeg } from '../../src/main/services/grading/transcode/tiff-decoder'
import { isTiffTruncated } from '../../src/main/services/grading/transcode/tiff-structure'
import { FIRST_DIRECTORY, directorySize, entryOf, tinyTiff } from './helpers/tiny-tiff'

const FAR_AWAY = 999_999

describe('isTiffTruncated — 夹具里没有的几种形状', () => {
  it('数据分成两块的 (位置和长度各是一个数组, 排在目录后面): 不算不完整, 也解得出; 真的少了一块才算', async () => {
    const two = tinyTiff({ strips: 2 })
    expect(isTiffTruncated(two)).toBe(false)
    const [page] = await decodeTiffToJpeg(two)
    expect([page.width, page.height]).toEqual([4, 4])
    expect(isTiffTruncated(two.subarray(0, two.length - 8))).toBe(true)
  })

  it('位置数组自己落在文件外面: 算不完整, 不读出界', () => {
    const two = tinyTiff({ strips: 2 })
    two.writeUInt32LE(FAR_AWAY, entryOf(two, FIRST_DIRECTORY, 273) + 8)
    expect(isTiffTruncated(two)).toBe(true)
  })

  it('带 JPEGTables (几页共用的一张 JPEG 表) 的: 表伸到文件外面算不完整, 在文件里不算', () => {
    const file = tinyTiff({ jpegTables: true })
    expect(isTiffTruncated(file)).toBe(false)
    file.writeUInt32LE(FAR_AWAY, entryOf(file, FIRST_DIRECTORY, 347) + 8)
    expect(isTiffTruncated(file)).toBe(true)
  })

  it('长度是 0 的空块 (稀疏 TIFF 里没写的那一块): 位置写到天边也不算', () => {
    const file = tinyTiff()
    file.writeUInt32LE(0, entryOf(file, FIRST_DIRECTORY, 279) + 8)
    file.writeUInt32LE(FAR_AWAY, entryOf(file, FIRST_DIRECTORY, 273) + 8)
    expect(isTiffTruncated(file)).toBe(false)
  })

  it('第一个目录的末尾被截掉两个字节 (下一目录的位置那一半): 页的数据都在, 不算「不完整」, 解码器也解得出', async () => {
    const full = tinyTiff()
    const cut = full.subarray(0, FIRST_DIRECTORY + 2 + 9 * 12 + 2)
    expect(isTiffTruncated(cut)).toBe(false)
    const [page] = await decodeTiffToJpeg(cut)
    expect([page.width, page.height]).toEqual([4, 4])
  })

  it('第一个目录被截掉一大半: 不算「不完整」(是整个文件读不了), 解码器报「解不开」, 不抛别的', async () => {
    const full = tinyTiff()
    const cut = full.subarray(0, FIRST_DIRECTORY + 2 + 5 * 12)
    expect(isTiffTruncated(cut)).toBe(false)
    await expect(decodeTiffToJpeg(cut)).rejects.toThrow(/^这张 TIFF 解不开/)
  })

  it('第二个目录自己被截掉一半: 算不完整, 不读出界', async () => {
    const full = tinyTiff({ pages: 2 })
    const second = FIRST_DIRECTORY + directorySize()
    const cut = full.subarray(0, second + 2 + 9 * 12 + 2)
    expect(isTiffTruncated(cut)).toBe(true)
    await expect(decodeTiffToJpeg(cut)).rejects.toThrow(/^这份 TIFF 不完整/)
  })

  it('平铺存的 TIFF (图切成方块存, 扫描软件常这么存; 仓库夹具里没有): 有一块的数据伸到文件外面也算不完整', async () => {
    const file = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#808080' } })
      .tiff({ tile: true, tileWidth: 32, tileHeight: 32 })
      .toBuffer()
    expect(isTiffTruncated(file)).toBe(false)
    // 第一块的位置 (TileOffsets 的数组) 写到天边
    const offsets = file.readUInt32LE(entryOf(file, file.readUInt32LE(4), 324) + 8)
    file.writeUInt32LE(FAR_AWAY, offsets)
    expect(isTiffTruncated(file)).toBe(true)
  })

  it('两页、每页两块的完整文件: 不算不完整, 解码器也认得出两页', async () => {
    const file = tinyTiff({ pages: 2, strips: 2 })
    expect(isTiffTruncated(file)).toBe(false)
    expect((await sharp(file, { pages: 1 }).metadata()).pages).toBe(2)
  })
})
