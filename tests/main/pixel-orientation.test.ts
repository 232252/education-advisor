// =============================================================
// 按 Exif 方向转像素 — HEIC 解码库不管的那一半 (ADR 0026 第 3 条)
// 缺陷形态: 只有 Exif 方向、没有旋转变换属性的 HEIC 解出来是横的。
// 契约: applyExifOrientation 按_orientation 把 RGBA 像素转正; 2–8 各是 Exif 规定的那一种,
// 5–8 换宽高, 其余原样。参照物是 sharp 的旋转 / 翻转(独立实现): 用它把正的图转成「存进文件的样子」,
// 再让被测函数转回来。原型里 6 / 8 两个方向写反过, 这八条逐一钉住。
// =============================================================

import sharp from 'sharp'
import type { Sharp } from 'sharp'
import { describe, expect, it } from 'vitest'
import {
  applyExifOrientation,
  flattenAlphaOntoWhite,
} from '../../src/main/services/grading/transcode/pixel-orientation'

interface Rgba {
  data: Buffer
  width: number
  height: number
}

/** 正的图: 6×4, 左上红、右上蓝、左下绿、右下黄 (四块各 3×2)。 */
function uprightPixels(): Rgba {
  const width = 6
  const height = 4
  const data = Buffer.alloc(width * height * 4, 255)
  const colors: Array<[number, number, number]> = [
    [220, 30, 30],
    [30, 120, 220],
    [30, 160, 60],
    [240, 200, 20],
  ]
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = colors[(y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1)]
      const at = (y * width + x) * 4
      data[at] = r
      data[at + 1] = g
      data[at + 2] = b
    }
  }
  return { data, width, height }
}

async function viaSharp(image: Rgba, op: (img: Sharp) => Sharp): Promise<Rgba> {
  const { data, info } = await op(
    sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }),
  )
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

/** 「存进文件的样子」= 显示变换的逆。显示变换按 Exif 规定 (N → 转回来要做的操作)。 */
const STORED: Record<number, Array<(img: Sharp) => Sharp>> = {
  2: [(img) => img.flop()], // 显示时左右翻
  3: [(img) => img.rotate(180)],
  4: [(img) => img.flip()], // 显示时上下翻
  // 5 显示时沿主对角线翻 (顺时针转 90 再左右翻), 自身成逆
  5: [(img) => img.rotate(90), (img) => img.flop()],
  // 6 显示时顺时针转 90
  6: [(img) => img.rotate(-90)],
  // 7 显示时沿副对角线翻 (顺时针转 90 再上下翻), 自身成逆
  7: [(img) => img.rotate(90), (img) => img.flip()],
  // 8 显示时逆时针转 90
  8: [(img) => img.rotate(90)],
}

describe('applyExifOrientation — 按 Exif 方向把像素转正', () => {
  it('八种方向逐一钉住: 存成那样的图转回来就是正的', async () => {
    const upright = uprightPixels()
    for (let orientation = 2; orientation <= 8; orientation++) {
      let stored = upright
      for (const op of STORED[orientation] ?? []) stored = await viaSharp(stored, op)
      const result = applyExifOrientation(stored.data, stored.width, stored.height, orientation)
      expect({ width: result.width, height: result.height }, `exif ${orientation} 尺寸`).toEqual({
        width: upright.width,
        height: upright.height,
      })
      expect(Buffer.from(result.data).equals(upright.data), `exif ${orientation} 像素`).toBe(true)
    }
  })

  it('5–8 换宽高, 2–4 不换', async () => {
    const upright = uprightPixels()
    for (const orientation of [5, 6, 7, 8]) {
      const stored = await viaSharp(upright, STORED[orientation][0])
      const result = applyExifOrientation(stored.data, stored.width, stored.height, orientation)
      expect([result.width, result.height]).toEqual([upright.width, upright.height])
    }
    const landscape = { data: upright.data, width: upright.height, height: upright.width }
    const rotated = applyExifOrientation(landscape.data, landscape.width, landscape.height, 6)
    expect([rotated.width, rotated.height]).toEqual([upright.width, upright.height])
    const kept = applyExifOrientation(landscape.data, landscape.width, landscape.height, 3)
    expect([kept.width, kept.height]).toEqual([landscape.width, landscape.height])
  })

  it('方向是 1 或不认识的值 (0、超出 1–8、小数、NaN): 原样返回(尺寸与像素都不变)', () => {
    const upright = uprightPixels()
    for (const orientation of [1, 0, 9, -1, 2.5, 6.5, Number.NaN]) {
      const result = applyExifOrientation(upright.data, upright.width, upright.height, orientation)
      expect([result.width, result.height], `orientation ${orientation}`).toEqual([upright.width, upright.height])
      expect(Buffer.from(result.data).equals(upright.data), `orientation ${orientation}`).toBe(true)
      // 原样返回: 就是原来那份像素, 不另拷一份
      expect(result.data).toBe(upright.data)
    }
  })

  it('像素长度与宽高对不上时报错, 不悄悄读出界', () => {
    expect(() => applyExifOrientation(Buffer.alloc(8), 4, 4, 6)).toThrow(/像素/)
  })
})

describe('flattenAlphaOntoWhite — 透明合成到白底', () => {
  it('全不透明的像素不动; 全透明的变白; 半透明按比例混白', () => {
    const rgba = Buffer.from([
      255, 0, 0, 255, //
      255, 0, 0, 0, //
      0, 0, 0, 128, //
    ])
    flattenAlphaOntoWhite(rgba)
    // 0 × 128/255 + 255 × (1 − 128/255) = 127
    expect([...rgba]).toEqual([
      255, 0, 0, 255, //
      255, 255, 255, 255, //
      127, 127, 127, 255,
    ])
  })
})
