// =============================================================
// HEIC 解码核心 — 解码 + 方向 + 编成 JPEG (ADR 0026 第 2、3 条)
// 缺陷形态: 改卷不认 HEIC (iPhone 原图); 解码库只应用文件自带的旋转变换, 不看 Exif 方向。
// 契约: 解出主图, 按「有变换就不动、没有变换才按 Exif 转」处理方向, 透明合成到白底, 编成 JPEG;
// 解不开的报中文错误 (不带原始堆栈)。这段代码在工作线程里跑, 这里直接调。
// 夹具是自制的四色块小图 (tests/fixtures/heic/README.md)。
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  decodeHeicToJpeg,
  resolveLibheifWasmPath,
} from '../../src/main/services/grading/transcode/heic-decode-core'
import {
  HEIC_MAX_PIXELS,
  TRANSCODE_JPEG_QUALITY,
  TRANSCODE_MAX_EDGE,
} from '../../src/main/services/grading/transcode/transcode-shared'

const fixture = (name: string): Buffer =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/heic', name))

/** 解成 JPEG 之后取一块区域的平均颜色 (避开 JPEG 的块边界) */
async function averageColor(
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

/** 四角: 左上、右上、左下、右下 */
async function cornerColors(jpeg: Buffer): Promise<Array<[number, number, number]>> {
  const meta = await sharp(jpeg).metadata()
  const w = meta.width ?? 0
  const h = meta.height ?? 0
  return Promise.all([
    averageColor(jpeg, 6, 20, 6, 6),
    averageColor(jpeg, w - 12, 20, 6, 6),
    averageColor(jpeg, 6, h - 12, 6, 6),
    averageColor(jpeg, w - 12, h - 12, 6, 6),
  ])
}

const near = (actual: [number, number, number], expected: [number, number, number]): boolean =>
  actual.every((channel, i) => Math.abs(channel - (expected[i] ?? 0)) <= 40)

/** JPEG 里第一张量化表的前 count 项 (按文件里的顺序; 质量越高, 表里的数越小) */
function quantTable(jpeg: Buffer, count: number): number[] {
  let at = 2 // 跳过开头的 FFD8
  while (at + 4 < jpeg.length) {
    if (jpeg[at] !== 0xff) throw new Error(`JPEG 的标记读歪了 (偏移 ${at})`)
    if (jpeg[at + 1] === 0xdb) return [...jpeg.subarray(at + 5, at + 5 + count)]
    at += 2 + jpeg.readUInt16BE(at + 2)
  }
  throw new Error('JPEG 里没有量化表')
}

describe('decodeHeicToJpeg — HEIC 解码 + 方向', () => {
  let wasmBinary: Buffer
  beforeAll(() => {
    wasmBinary = fs.readFileSync(resolveLibheifWasmPath())
  })

  it('不带方向信息的图: 解出来是 64×96 的 JPEG, 没有转方向', async () => {
    const result = await decodeHeicToJpeg({ heic: fixture('quadrant.heic'), wasmBinary })
    expect([result.width, result.height]).toEqual([64, 96])
    expect(result.orientationApplied).toBe(0)
    const meta = await sharp(result.jpeg).metadata()
    expect(meta.format).toBe('jpeg')
    expect([meta.width, meta.height]).toEqual([64, 96])
    expect(result.jpeg.length).toBeGreaterThan(200)
  })

  it('四角颜色: 左上红、右上蓝、左下绿、右下黄', async () => {
    const result = await decodeHeicToJpeg({ heic: fixture('quadrant.heic'), wasmBinary })
    const [topLeft, topRight, bottomLeft, bottomRight] = await cornerColors(result.jpeg)
    expect(near(topLeft, [220, 30, 30]), `左上 ${topLeft}`).toBe(true)
    expect(near(topRight, [30, 120, 220]), `右上 ${topRight}`).toBe(true)
    expect(near(bottomLeft, [30, 160, 60]), `左下 ${bottomLeft}`).toBe(true)
    expect(near(bottomRight, [240, 200, 20]), `右下 ${bottomRight}`).toBe(true)
  })

  it('十五张夹具都转回正的: 带变换的靠解码库, 只有 Exif 的靠自己转 (八种方向逐一)', async () => {
    const reference = await decodeHeicToJpeg({ heic: fixture('quadrant.heic'), wasmBinary })
    const expected = await sharp(reference.jpeg).raw().toBuffer({ resolveWithObject: true })
    const names = [
      ...[2, 3, 4, 5, 6, 7, 8].map((n) => `quadrant-exif${n}.heic`),
      ...[2, 3, 4, 5, 6, 7, 8].map((n) => `quadrant-exifonly${n}.heic`),
    ]
    for (const name of names) {
      const onlyExif = name.includes('exifonly')
      const orientation = Number(/(\d)\.heic$/.exec(name)?.[1])
      const result = await decodeHeicToJpeg({ heic: fixture(name), wasmBinary })
      expect([result.width, result.height], name).toEqual([64, 96])
      // 有变换的: 解码库转过了, 不能再转; 只有 Exif 的: 按 Exif 转
      expect(result.orientationApplied, name).toBe(onlyExif ? orientation : 0)
      const actual = await sharp(result.jpeg).raw().toBuffer({ resolveWithObject: true })
      expect([actual.info.width, actual.info.height], name).toEqual([64, 96])
      let sum = 0
      for (let i = 0; i < expected.data.length; i++) {
        sum += Math.abs(expected.data[i] - actual.data[i])
      }
      expect(sum / expected.data.length, name).toBeLessThan(12)
      // 顶部黑三角的记号在最上一行的中间 (正的图才有)
      const mark = await averageColor(result.jpeg, 29, 3, 6, 5)
      expect(mark[0] + mark[1] + mark[2], name).toBeLessThan(200)
    }
  })

  it('iloc 是版本 1 的那几份 (iPhone 的布局): 解码库认, 结果与版本 0 的原图逐像素相同、方向处理一致', async () => {
    const pairs: Array<[string, string]> = [
      ['quadrant.heic', 'quadrant-iloc1.heic'],
      ['quadrant-exif6.heic', 'quadrant-exif6-iloc1.heic'],
      ['quadrant-exifonly6.heic', 'quadrant-exifonly6-iloc1.heic'],
      ['quadrant-exifonly8.heic', 'quadrant-exifonly8-iloc1.heic'],
    ]
    for (const [version0, version1] of pairs) {
      const before = await decodeHeicToJpeg({ heic: fixture(version0), wasmBinary })
      const after = await decodeHeicToJpeg({ heic: fixture(version1), wasmBinary })
      expect(after.orientationApplied, version1).toBe(before.orientationApplied)
      const a = await sharp(before.jpeg).raw().toBuffer({ resolveWithObject: true })
      const b = await sharp(after.jpeg).raw().toBuffer({ resolveWithObject: true })
      expect([a.info.width, a.info.height], version1).toEqual([b.info.width, b.info.height])
      expect(a.data.equals(b.data), version1).toBe(true)
    }
  })

  it('带透明通道的图: 透明处是纸的颜色 (白), 不是黑; 半透明的与白混合', async () => {
    const result = await decodeHeicToJpeg({ heic: fixture('quadrant-alpha.heic'), wasmBinary })
    expect([result.width, result.height]).toEqual([64, 96])
    const transparent = await averageColor(result.jpeg, 4, 70, 6, 6)
    const half = await averageColor(result.jpeg, 12, 44, 6, 6)
    expect(transparent.every((channel) => channel >= 245), `透明处 ${transparent}`).toBe(true)
    // 0 × 128/255 + 255 × (1 − 128/255) = 127
    expect(half.every((channel) => Math.abs(channel - 127) <= 8), `半透明 ${half}`).toBe(true)
    expect(near(await averageColor(result.jpeg, 48, 20, 6, 6), [30, 120, 220])).toBe(true)
    expect(near(await averageColor(result.jpeg, 48, 80, 6, 6), [240, 200, 20])).toBe(true)
  })

  it('长边超过上限才缩: 上限设成 40 时 64×96 缩成 27×40 (四块颜色还在各自的角上), 上限 1000 的不动', async () => {
    const shrunk = await decodeHeicToJpeg({ heic: fixture('quadrant.heic'), wasmBinary, maxEdge: 40 })
    expect([shrunk.width, shrunk.height]).toEqual([27, 40])
    const meta = await sharp(shrunk.jpeg).metadata()
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 27, 40])
    // 四块各占一角 (缩完是 27×40: 上面取第 4–10 行, 下面取倒数第 10–4 行)
    const right = 27 - 8
    const bottom = 40 - 10
    const topLeft = await averageColor(shrunk.jpeg, 2, 4, 6, 6)
    const topRight = await averageColor(shrunk.jpeg, right, 4, 6, 6)
    const bottomLeft = await averageColor(shrunk.jpeg, 2, bottom, 6, 6)
    const bottomRight = await averageColor(shrunk.jpeg, right, bottom, 6, 6)
    expect(near(topLeft, [220, 30, 30]), `左上 ${topLeft}`).toBe(true)
    expect(near(topRight, [30, 120, 220]), `右上 ${topRight}`).toBe(true)
    expect(near(bottomLeft, [30, 160, 60]), `左下 ${bottomLeft}`).toBe(true)
    expect(near(bottomRight, [240, 200, 20]), `右下 ${bottomRight}`).toBe(true)
    // 不用缩的照旧: 尺寸不变, 方向照样处理
    const kept = await decodeHeicToJpeg({
      heic: fixture('quadrant-exifonly6.heic'),
      wasmBinary,
      maxEdge: 1000,
    })
    expect([kept.width, kept.height, kept.orientationApplied]).toEqual([64, 96, 6])
  })

  it('不是 HEIC 的字节: 报「解不开」, 不带原始堆栈', async () => {
    await expect(
      decodeHeicToJpeg({ heic: Buffer.from('this is not an image at all'), wasmBinary }),
    ).rejects.toThrow(/解不开/)
  })

  it('截断的 HEIC: 报「解不开」', async () => {
    const full = fixture('quadrant.heic')
    await expect(decodeHeicToJpeg({ heic: full.subarray(0, 300), wasmBinary })).rejects.toThrow(/解不开/)
  })

  it('空文件: 报「解不开」', async () => {
    await expect(decodeHeicToJpeg({ heic: Buffer.alloc(0), wasmBinary })).rejects.toThrow(/解不开/)
  })
})

describe('常量 — 这一批定下的三个数', () => {
  it('输出长边上限 8192 (iPhone 的 4800 万像素是 8064, 到不了这条线), JPEG 质量 90, 解码前像素上限 8000 万', () => {
    expect(TRANSCODE_MAX_EDGE).toBe(8192)
    expect(TRANSCODE_JPEG_QUALITY).toBe(90)
    expect(HEIC_MAX_PIXELS).toBe(80_000_000)
  })

  it('编 JPEG 时真的用上了质量 90 (只钉常量钉不住「有没有用上它」): 量化表是标准亮度表按质量 90 缩小的样子, 第一项是 3 (质量 10 的话是 80)', async () => {
    const wasmBinary = fs.readFileSync(resolveLibheifWasmPath())
    const { jpeg } = await decodeHeicToJpeg({ heic: fixture('quadrant.heic'), wasmBinary })
    expect(quantTable(jpeg, 4)).toEqual([3, 2, 2, 3])
  })
})

describe('decodeHeicToJpeg — 解码组件加载失败', () => {
  it('wasm 的字节不对: 报「解码组件加载失败」, 不把加载器的原始报错抛给教师; 之后用对的 wasm 照样能解', async () => {
    const wasmBinary = fs.readFileSync(resolveLibheifWasmPath())
    await expect(
      decodeHeicToJpeg({
        heic: fixture('quadrant.heic'),
        wasmBinary: Buffer.from('these are not wasm bytes at all'),
      }),
    ).rejects.toThrow('HEIC 解码组件加载失败（libheif）')
    const after = await decodeHeicToJpeg({ heic: fixture('quadrant.heic'), wasmBinary })
    expect([after.width, after.height]).toEqual([64, 96])
  })
})

describe('resolveLibheifWasmPath — libheif-js 的 wasm 在哪', () => {
  it('指向 libheif-js 包里那个独立的 wasm 文件, 文件存在且不是空的', () => {
    const resolved = resolveLibheifWasmPath()
    expect(resolved.replace(/\\/g, '/')).toMatch(/libheif-js\/libheif-wasm\/libheif\.wasm$/)
    expect(fs.statSync(resolved).size).toBeGreaterThan(1_000_000)
  })
})
