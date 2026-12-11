// =============================================================
// grading/transcode/heic-decode-core — HEIC → JPEG 的解码核心 (ADR 0026 第 2、3 条)
//
// 在工作线程里跑 (heic-worker.ts), 单测里也直接调。只依赖 libheif-js (WASM) 与 @napi-rs/canvas。
//   解码 → 方向 (有旋转变换的解码库已转好; 只有 Exif 方向的自己转) → 透明合成到白底 → 编成 JPEG。
// 解不开的一律报中文错误——这些话会原样出现在教师眼前的导入失败提示里。
// =============================================================

import { createRequire } from 'node:module'
import { createCanvas, ImageData } from '@napi-rs/canvas'
import { readHeifOrientationInfo } from './heif-container'
import { applyExifOrientation, flattenAlphaOntoWhite } from './pixel-orientation'
import {
  HEIC_MAX_PIXELS,
  TRANSCODE_JPEG_QUALITY,
  TRANSCODE_MAX_EDGE,
  type TranscodedPage,
} from './transcode-shared'

const requireFromHere = createRequire(import.meta.url)

/** libheif-js 包里那个独立的 wasm 文件 (1.46MB)。 */
export function resolveLibheifWasmPath(): string {
  return requireFromHere.resolve('libheif-js/libheif-wasm/libheif.wasm')
}

interface LibheifImage {
  get_width(): number
  get_height(): number
  is_primary(): boolean
  display(
    target: { data: Uint8ClampedArray; width: number; height: number },
    callback: (data: unknown) => void,
  ): void
  free(): void
}

interface LibheifModule {
  /** 有的版本是同步就绪的 (没有这个属性); 有的就是一个要等 的 Promise */
  ready: Promise<unknown> | undefined
  HeifDecoder: new () => { decode(input: Uint8Array): LibheifImage[] }
}

type LibheifFactory = (options: { wasmBinary: ArrayBuffer | Uint8Array }) => LibheifModule

let cached: { source: Uint8Array; module: LibheifModule } | null = null

/**
 * 加载 libheif-js: 用包里最小的那一套 (91KB 加载器 + 独立的 wasm), 不走包自带的入口——
 * 那个入口按当前工作目录的相对路径读 wasm, 在打包后的应用里读不到。
 */
async function loadLibheif(wasmBinary: Uint8Array): Promise<LibheifModule> {
  if (cached && cached.source === wasmBinary) return cached.module
  const factory = requireFromHere('libheif-js/libheif-wasm/libheif.js') as LibheifFactory
  const libheif = factory({ wasmBinary })
  if (libheif.ready) await libheif.ready
  cached = { source: wasmBinary, module: libheif }
  return libheif
}

export interface HeicDecodeResult extends TranscodedPage {
  /** 实际按 Exif 方向转了的值 (2–8); 没转是 0 */
  orientationApplied: number
}

/** 挑主图: 标了 primary 的那张; 都没标就挑最大的 (缩略图很小)。 */
function pickPrimary(images: LibheifImage[]): LibheifImage {
  const marked = images.find((image) => {
    try {
      return image.is_primary()
    } catch {
      return false
    }
  })
  if (marked) return marked
  return images.reduce((best, image) =>
    image.get_width() * image.get_height() > best.get_width() * best.get_height() ? image : best,
  )
}

/**
 * 把一张 HEIC / HEIF 的字节解成 JPEG。
 * @param maxEdge 输出长边的上限; 默认 TRANSCODE_MAX_EDGE (单测里调小, 夹具都是小图)
 * @throws {Error} 中文说明的「解不开 / 太大」; 不带原始堆栈
 */
export async function decodeHeicToJpeg(input: {
  heic: Uint8Array
  wasmBinary: Uint8Array
  maxEdge?: number
}): Promise<HeicDecodeResult> {
  const heic = input.heic
  const wasmBinary = input.wasmBinary
  const maxEdge = input.maxEdge ?? TRANSCODE_MAX_EDGE
  if (heic.length === 0) throw new Error('这张 HEIC 是空文件，解不开')

  // 方向信息先读: 解码失败也不会走到后面
  const info = readHeifOrientationInfo(heic)

  let libheif: LibheifModule
  try {
    libheif = await loadLibheif(wasmBinary)
  } catch {
    throw new Error('HEIC 解码组件加载失败（libheif）')
  }

  let images: LibheifImage[] = []
  try {
    images = new libheif.HeifDecoder().decode(heic)
  } catch {
    images = []
  }
  if (images.length === 0) {
    throw new Error('这张 HEIC 解不开（文件可能已损坏，或是 AVIF 这一种不支持的照片）')
  }

  const primary = pickPrimary(images)
  const width = primary.get_width()
  const height = primary.get_height()
  if (!(width > 0 && height > 0) || width * height > HEIC_MAX_PIXELS) {
    for (const image of images) image.free()
    throw new Error(`这张 HEIC 的尺寸不对或太大（${width}×${height}），解不开`)
  }

  const target = { data: new Uint8ClampedArray(width * height * 4), width, height }
  const displayed = await new Promise<boolean>((resolve) => {
    primary.display(target, (data) => resolve(data != null))
  })
  for (const image of images) image.free()
  if (!displayed) throw new Error('这张 HEIC 解不开（解码失败）')

  // 文件自带旋转变换的, 解码库已经转正了, 不能再按 Exif 转一次 (iPhone 原图两处都有)
  let orientationApplied = 0
  let oriented: { data: Uint8ClampedArray; width: number; height: number } = target
  if (info && !info.hasTransform && info.exifOrientation && info.exifOrientation >= 2) {
    const turned = applyExifOrientation(target.data, width, height, info.exifOrientation)
    // 传进去的是 Uint8ClampedArray, 出来的也是 (原样返回或新分配一个)
    oriented = {
      data: turned.data as Uint8ClampedArray,
      width: turned.width,
      height: turned.height,
    }
    orientationApplied = info.exifOrientation
  }
  flattenAlphaOntoWhite(oriented.data)

  // 长边超过上限才缩 (iPhone 的 4800 万像素是 8064, 到不了这条线)
  const scale = Math.min(1, maxEdge / Math.max(oriented.width, oriented.height))
  const outWidth = Math.max(1, Math.round(oriented.width * scale))
  const outHeight = Math.max(1, Math.round(oriented.height * scale))
  const source = createCanvas(oriented.width, oriented.height)
  source
    .getContext('2d')
    .putImageData(new ImageData(oriented.data, oriented.width, oriented.height), 0, 0)
  const canvas = scale === 1 ? source : createCanvas(outWidth, outHeight)
  if (scale !== 1) {
    const ctx = canvas.getContext('2d')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, outWidth, outHeight)
  }
  const encoded = await canvas.encode('jpeg', TRANSCODE_JPEG_QUALITY)
  const jpeg = Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength)
  return { jpeg, width: outWidth, height: outHeight, orientationApplied }
}
