// =============================================================
// TIFF 解码 — 逐页转成 JPEG (ADR 0026 第 4 条)
// 缺陷形态: 改卷不认 TIFF (扫描仪的常见格式); 纯 JS 的解码器会卡死或解错, 只有 sharp 可靠。
// 契约: 多页 TIFF 逐页出图、每页是它自己的内容; 扫描仪的几种压缩 (灰度 LZW / 黑白二值 G4 / JPEG) 都认;
// 按方向标签自动转正; 透明合成到白底; 页数与长边有上限; 解不开、组件缺失各有中文说明;
// 没拷完整的 (后面的页或半页数据不在文件里) 报「不完整」, 不悄悄少页。
// 夹具: 单页的用 sharp 现生成; 多页与扫描仪形态的在 tests/fixtures/tiff (Pillow 造, 见那里的 README)。
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import type { Sharp } from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import {
  TRANSCODE_MAX_PAGES,
  decodeTiffToJpeg,
} from '../../src/main/services/grading/transcode/tiff-decoder'
import { isTiffTruncated } from '../../src/main/services/grading/transcode/tiff-structure'
import { TIFF_DECODE_TIMEOUT_MS } from '../../src/main/services/grading/transcode/transcode-shared'
import { FIRST_DIRECTORY, directorySize, entryOf, tinyTiff } from './helpers/tiny-tiff'

async function tiffPage(
  width: number,
  height: number,
  options: {
    background?: string
    alpha?: boolean
    extra?: Parameters<Sharp['tiff']>[0]
    orient?: number
    mark?: boolean
    mono?: boolean
  } = {},
): Promise<Buffer> {
  let image = sharp({
    create: {
      width,
      height,
      channels: options.alpha ? 4 : 3,
      background: options.background ?? '#dc1e1e',
    },
  })
  if (options.mark) {
    // 左上角一个黑方块 (记「左上」)
    const square = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#000"/></svg>`,
    )
    image = sharp(await image.png().toBuffer()).composite([{ input: square, left: 0, top: 0 }])
  }
  if (options.mono) image = image.toColourspace('b-w')
  if (options.orient) image = image.withMetadata({ orientation: options.orient })
  return image.tiff({ compression: 'lzw', ...(options.extra ?? {}) }).toBuffer()
}

async function pixel(jpeg: Buffer, x: number, y: number): Promise<[number, number, number]> {
  const { data } = await sharp(jpeg)
    .extract({ left: x, top: y, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true })
  return [data[0], data[1], data[2]]
}

/** 一块区域的平均颜色之和 (避开 JPEG 的块边界): 黑约 0、白约 765 */
async function brightness(jpeg: Buffer, left: number, top: number): Promise<number> {
  const [r, g, b] = await average(jpeg, left, top, 4, 4)
  return r + g + b
}

async function average(
  jpeg: Buffer,
  left: number,
  top: number,
  width: number,
  height: number,
): Promise<[number, number, number]> {
  const { data, info } = await sharp(jpeg)
    .extract({ left, top, width, height })
    .raw()
    .toBuffer({ resolveWithObject: true })
  let r = 0
  let g = 0
  let b = 0
  for (let at = 0; at < data.length; at += info.channels) {
    r += data[at]
    g += data[at + 1]
    b += data[at + 2]
  }
  const n = data.length / info.channels
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)]
}

/** 四角的明暗: 左上、右上、左下、右下 */
async function cornerBrightness(jpeg: Buffer): Promise<[number, number, number, number]> {
  const meta = await sharp(jpeg).metadata()
  const w = meta.width ?? 0
  const h = meta.height ?? 0
  return Promise.all([
    brightness(jpeg, 1, 1),
    brightness(jpeg, w - 5, 1),
    brightness(jpeg, 1, h - 5),
    brightness(jpeg, w - 5, h - 5),
  ]) as Promise<[number, number, number, number]>
}

const near = (actual: [number, number, number], expected: [number, number, number]): boolean =>
  actual.every((channel, i) => Math.abs(channel - (expected[i] ?? 0)) <= 12)

const fixture = (name: string): Buffer =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/tiff', name))

describe('decodeTiffToJpeg — TIFF 逐页转成 JPEG', () => {
  it('单页彩色 TIFF: 出一张 JPEG, 尺寸不变, 颜色对得上', async () => {
    const tiff = await tiffPage(40, 30, { background: '#dc1e1e' })
    const pages = await decodeTiffToJpeg(tiff)
    expect(pages).toHaveLength(1)
    expect([pages[0].width, pages[0].height]).toEqual([40, 30])
    const meta = await sharp(pages[0].jpeg).metadata()
    expect(meta.format).toBe('jpeg')
    expect(near(await pixel(pages[0].jpeg, 20, 15), [220, 30, 30])).toBe(true)
  })

  it('多页 TIFF、每页尺寸不一样: 逐页出图, 每一页是它自己的尺寸和内容', async () => {
    const out = await decodeTiffToJpeg(fixture('multipage-sized.tif'))
    expect(out.map((page) => [page.width, page.height])).toEqual([
      [12, 8],
      [10, 14],
      [9, 9],
    ])
    expect(near(await pixel(out[0].jpeg, 6, 4), [220, 30, 30])).toBe(true)
    expect(near(await pixel(out[1].jpeg, 5, 7), [30, 120, 220])).toBe(true)
    expect(near(await pixel(out[2].jpeg, 4, 4), [30, 160, 96])).toBe(true)
  })

  // 三页的记号依次在左上 / 右上 / 右下
  it.each([
    ['scan-gray-multipage.tif', '灰度 + LZW'],
    ['scan-bitonal-g4.tif', '黑白二值 + G4'],
    ['scan-jpeg.tif', 'JPEG 压缩'],
  ])('扫描仪形态的 TIFF (%s, %s): 三页都出图, 每页的记号在自己的角上、其余三角是白的', async (name) => {
    const out = await decodeTiffToJpeg(fixture(name))
    expect(out.map((page) => [page.width, page.height])).toEqual([
      [120, 160],
      [120, 160],
      [120, 160],
    ])
    const expected: Array<[number, number, number, number]> = [
      [0, 765, 765, 765],
      [765, 0, 765, 765],
      [765, 765, 765, 0],
    ]
    for (const [index, page] of out.entries()) {
      const corners = await cornerBrightness(page.jpeg)
      corners.forEach((value, corner) => {
        expect(expected[index][corner] === 0 ? value < 100 : value > 720, `第 ${index + 1} 页第 ${corner} 个角 ${value}`).toBe(true)
      })
    }
  })

  it('8 位灰度、调色板、16 位灰度的 TIFF 都能转', async () => {
    const gray = await tiffPage(16, 16, { background: '#808080', mono: true })
    expect((await sharp(gray).metadata()).channels).toBe(1)
    for (const tiff of [gray, fixture('palette.tif'), fixture('gray16.tif')]) {
      const pages = await decodeTiffToJpeg(tiff)
      expect(pages).toHaveLength(1)
      expect((await sharp(pages[0].jpeg).metadata()).format).toBe('jpeg')
    }
    const [grayOut] = await decodeTiffToJpeg(gray)
    const [paletteOut] = await decodeTiffToJpeg(fixture('palette.tif'))
    const [gray16Out] = await decodeTiffToJpeg(fixture('gray16.tif'))
    expect(near(await pixel(grayOut.jpeg, 8, 8), [128, 128, 128])).toBe(true)
    expect(near(await pixel(paletteOut.jpeg, 8, 8), [30, 120, 220])).toBe(true)
    expect(near(await pixel(gray16Out.jpeg, 8, 8), [128, 128, 128])).toBe(true)
  })

  it('带 Alpha 的 TIFF: 透明处合成成白色, 不是黑色', async () => {
    const tiff = await sharp({
      create: { width: 20, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .tiff({ compression: 'lzw' })
      .toBuffer()
    const [page] = await decodeTiffToJpeg(tiff)
    expect(near(await pixel(page.jpeg, 10, 10), [255, 255, 255])).toBe(true)
  })

  it('方向标签是 6 的 TIFF: 转成 JPEG 时自动转正 (存的是 30×20, 出来是 20×30), 记号从左上转到右上', async () => {
    const tiff = await tiffPage(30, 20, { background: '#dc1e1e', orient: 6, mark: true })
    expect([30, 20]).toEqual([(await sharp(tiff).metadata()).width, (await sharp(tiff).metadata()).height])
    const [page] = await decodeTiffToJpeg(tiff)
    expect([page.width, page.height]).toEqual([20, 30])
    // 转正之后: 左上是红底 (约 280), 右上是黑记号 (约 0)
    const [topLeft, topRight, ,] = await cornerBrightness(page.jpeg)
    expect(topLeft, `左上 ${topLeft}`).toBeGreaterThan(240)
    expect(topRight, `右上 ${topRight}`).toBeLessThan(100)
  })

  it('不压缩的 TIFF 也认', async () => {
    const tiff = await tiffPage(10, 10, { extra: { compression: 'none' } })
    expect(await decodeTiffToJpeg(tiff)).toHaveLength(1)
  })

  it('长边超过上限才缩: 上限设成 40 时 100×10 缩成 40×4, 30×10 的不动', async () => {
    const wide = await tiffPage(100, 10)
    const small = await tiffPage(30, 10)
    const shrunk = (await decodeTiffToJpeg(wide, { maxEdge: 40 }))[0]
    expect([shrunk.width, shrunk.height]).toEqual([40, 4])
    const kept = (await decodeTiffToJpeg(small, { maxEdge: 40 }))[0]
    expect([kept.width, kept.height]).toEqual([30, 10])
  })

  it('页数超过上限: 说明有几页、上限多少; 上限默认 200', async () => {
    expect(TRANSCODE_MAX_PAGES).toBe(200)
    await expect(decodeTiffToJpeg(fixture('multipage-sized.tif'), { maxPages: 2 })).rejects.toThrow(
      '这张 TIFF 有 3 页，超过了一次最多转 2 页的上限',
    )
    await expect(decodeTiffToJpeg(fixture('multipage-sized.tif'), { maxPages: 3 })).resolves.toHaveLength(3)
  })

  it('不是 TIFF 的字节: 报「解不开」', async () => {
    await expect(decodeTiffToJpeg(Buffer.from('II*\0 not really a tiff'))).rejects.toThrow(/解不开/)
    await expect(decodeTiffToJpeg(Buffer.alloc(0))).rejects.toThrow(/解不开/)
  })

  it('转太久: 到时限就报「解不开或太大」, 不一直等 (时限默认 300 秒)', async () => {
    expect(TIFF_DECODE_TIMEOUT_MS).toBe(300_000)
    const tiff = await tiffPage(8, 8)
    // 一个永远不回话的 sharp: 叫得动, 但读不出元数据
    const hungSharp = (() => ({ metadata: () => new Promise<never>(() => {}) })) as unknown as typeof sharp
    await expect(
      decodeTiffToJpeg(tiff, { loadSharp: async () => hungSharp, timeoutMs: 10 }),
    ).rejects.toThrow('这张 TIFF 解不开或太大（超过 300 秒还没转完，已停止）')
  })

  it('解码组件加载不了: 报「缺少 TIFF 解码组件」, 不把加载失败的堆栈抛给教师', async () => {
    const tiff = await tiffPage(8, 8)
    await expect(
      decodeTiffToJpeg(tiff, {
        loadSharp: async () => {
          throw new Error('Cannot find module sharp')
        },
      }),
    ).rejects.toThrow('这台电脑上的安装包里缺少 TIFF 解码组件（sharp）')
  })

  it('解码组件第一次加载失败不留在缓存里: 下一次导入再试 (偶发的一次失败不该让 TIFF 从此一直报缺组件)', async () => {
    const realSharp = await import('sharp')
    let failuresLeft = 1
    // 另起一份模块实例 (单独一份「加载过没有」的缓存), 它里面懒加载的 sharp 走上面这个替身
    vi.resetModules()
    vi.doMock('sharp', () => {
      if (failuresLeft > 0) {
        failuresLeft--
        throw new Error('EPERM: operation not permitted, rename sharp-win32-x64.node')
      }
      return realSharp
    })
    try {
      const fresh = await import('../../src/main/services/grading/transcode/tiff-decoder')
      const tiff = await tiffPage(8, 8)
      await expect(fresh.decodeTiffToJpeg(tiff)).rejects.toThrow(
        '这台电脑上的安装包里缺少 TIFF 解码组件（sharp）',
      )
      expect(await fresh.decodeTiffToJpeg(tiff)).toHaveLength(1)
    } finally {
      vi.doUnmock('sharp')
    }
  })
})

/** 一份 TIFF 的目录链 (测试里改文件用, 不依赖被测模块): 小端的经典 TIFF */
function directoryChain(buf: Buffer): Array<{ at: number; nextAt: number }> {
  expect(buf.toString('latin1', 0, 4)).toBe('II*\0')
  const out: Array<{ at: number; nextAt: number }> = []
  let at = buf.readUInt32LE(4)
  while (at !== 0 && out.length < 16) {
    const nextAt = at + 2 + buf.readUInt16LE(at) * 12
    out.push({ at, nextAt })
    at = buf.readUInt32LE(nextAt)
  }
  return out
}

/** 某个目录里一个标签的条目从哪儿开始 (找不到时测试直接失败) */
function entryAt(buf: Buffer, directoryAt: number, tag: number): number {
  const at = entryOf(buf, directoryAt, tag)
  if (at < 0) throw new Error(`目录里没有标签 ${tag}`)
  return at
}

describe('isTiffTruncated — 单独看这个检查', () => {
  it('大端的 TIFF 也查: 第二个目录没了算不完整', () => {
    const two = tinyTiff({ bigEndian: true, pages: 2 })
    expect(isTiffTruncated(two)).toBe(false)
    expect(isTiffTruncated(two.subarray(0, two.length - 16 - 2 - 9 * 12 - 4))).toBe(true)
  })

  it('BigTIFF (目录是另一种布局) 不查: 回 false, 交给解码库', () => {
    const big = tinyTiff()
    big.write('II+\0', 0, 'latin1')
    expect(isTiffTruncated(big.subarray(0, big.length - 8))).toBe(false)
  })

  it('目录链成环: 不无限走下去, 也不算不完整', () => {
    const two = tinyTiff({ pages: 2 })
    const second = FIRST_DIRECTORY + directorySize()
    two.writeUInt32LE(FIRST_DIRECTORY, second + 2 + 9 * 12) // 第二个目录指回第一个
    expect(isTiffTruncated(two)).toBe(false)
  })

  it('不到 8 个字节的、文件头不对的: 都回 false', () => {
    expect(isTiffTruncated(new Uint8Array(0))).toBe(false)
    expect(isTiffTruncated(Buffer.from('II*\0'))).toBe(false)
    expect(isTiffTruncated(Buffer.from('PK\x03\x04 not a tiff at all, really'))).toBe(false)
  })
})

describe('decodeTiffToJpeg — 没拷完整的 TIFF 不悄悄少页', () => {
  it('多页的扫描件只拷到一半 (后面的目录整个没了): 报「不完整」, 不是只转出前面的页', async () => {
    const full = fixture('scan-gray-multipage.tif')
    const last = directoryChain(full).at(-1)
    const cut = full.subarray(0, last?.at ?? 0)
    // 对照: 解码库自己不觉得有问题, 只看得到前两页——所以要自己查目录链
    expect((await sharp(cut, { pages: 1 }).metadata()).pages).toBe(2)
    await expect(decodeTiffToJpeg(cut)).rejects.toThrow(
      '这份 TIFF 不完整（文件可能没拷完），后面的内容读不到；请重新拷贝或重新扫描',
    )
  })

  it('只拷到第二个目录的前面: 同样报「不完整」', async () => {
    const full = fixture('scan-gray-multipage.tif')
    const second = directoryChain(full)[1]
    await expect(decodeTiffToJpeg(full.subarray(0, second?.at ?? 0))).rejects.toThrow(/^这份 TIFF 不完整/)
  })

  it('目录还在、数据不够 (每一页的数据长度超出文件): 报「不完整」, 不把补了空白的半页交出去', async () => {
    for (const name of [
      'scan-gray-multipage.tif',
      'scan-jpeg.tif',
      'scan-bitonal-g4.tif',
      'multipage-sized.tif',
      'palette.tif',
    ]) {
      const full = fixture(name)
      const patched = Buffer.from(full)
      const last = directoryChain(patched).at(-1)
      patched.writeUInt32LE(full.length * 2, entryAt(patched, last?.at ?? 0, 279) + 8)
      // 对照: 解码库连 failOn: truncated 也不报错, 照样出一张补了空白的图
      await expect(sharp(patched, { page: 0, failOn: 'truncated' }).jpeg().toBuffer()).resolves.toBeInstanceOf(
        Buffer,
      )
      await expect(decodeTiffToJpeg(patched), name).rejects.toThrow(/^这份 TIFF 不完整/)
    }
  })

  it('目录在前、数据在后的小图: 真的截掉一半数据也报「不完整」; 完整的能转', async () => {
    const full = tinyTiff()
    expect(await decodeTiffToJpeg(full)).toHaveLength(1)
    await expect(decodeTiffToJpeg(full.subarray(0, full.length - 8))).rejects.toThrow(/^这份 TIFF 不完整/)
  })

  it('别的坏文件照旧报「解不开」, 不被说成不完整', async () => {
    await expect(decodeTiffToJpeg(Buffer.from('II*\0 not really a tiff'))).rejects.toThrow(/^这张 TIFF 解不开/)
  })

  it('文件头对、后面全是乱码: 只报这两句中文之一, 不抛别的', async () => {
    let seed = 777
    for (let round = 0; round < 200; round++) {
      const bytes = Buffer.alloc(40 + round)
      Buffer.from('II*\0').copy(bytes, 0)
      for (let i = 4; i < bytes.length; i++) {
        seed = (seed * 1103515245 + 12345) >>> 0
        bytes[i] = seed >>> 24
      }
      await expect(decodeTiffToJpeg(bytes), `第 ${round} 轮`).rejects.toThrow(
        /^(这份 TIFF 不完整|这张 TIFF 解不开)/,
      )
    }
  })
})
