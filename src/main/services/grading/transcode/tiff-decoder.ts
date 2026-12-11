// =============================================================
// grading/transcode/tiff-decoder — TIFF 逐页转成 JPEG (ADR 0026 第 4 条)
//
// 只有 sharp (libvips) 能可靠地解扫描仪的 TIFF: 纯 JS 的解码器遇到不带结束码的 LZW 会死循环,
// 调色板 / CMYK 会解错。sharp 是懒加载的——加载不了只让 TIFF 导入报「缺少组件」, 不影响应用启动与 HEIC。
// 转换有时限: sharp 卡住时拦不住它, 但转码是排队的, 这一份不能把后面排着的全挡住。
// 没拷完整的扫描件解码库不报错 (悄悄少页 / 半页补成空白), 转码前先自己查目录链与数据 (tiff-structure)。
// 解不开的一律报中文错误。
// =============================================================

import type sharp from 'sharp'
import { isTiffTruncated } from './tiff-structure'
import {
  errorReason,
  TIFF_DECODE_TIMEOUT_MS,
  TRANSCODE_JPEG_QUALITY,
  TRANSCODE_MAX_EDGE,
  TRANSCODE_MAX_PAGES,
  type TranscodedPage,
} from './transcode-shared'

type SharpFn = typeof sharp

export { TRANSCODE_MAX_PAGES }

export interface TiffDecodeOptions {
  maxPages?: number
  maxEdge?: number
  /** 怎么加载 sharp (单测里换成会失败的) */
  loadSharp?: () => Promise<SharpFn>
  /** 等多久 (毫秒); 默认 TIFF_DECODE_TIMEOUT_MS */
  timeoutMs?: number
}

const TIMEOUT_SECONDS = Math.round(TIFF_DECODE_TIMEOUT_MS / 1000)

let sharpPromise: Promise<SharpFn> | null = null

/**
 * 走 default: sharp 是 CommonJS 包, 原生 import() 的命名空间上那个函数挂在 default 上 (与 updater-lazy 同一种写法)。
 * 真实运行时的核对在 tests/main/lazy-import-interop.test.ts。
 * 用 import() 而不是 createRequire: 单测里的替身拦得住它。加载失败不缓存, 下次导入再试。
 */
const loadSharp = (): Promise<SharpFn> => {
  if (!sharpPromise) {
    sharpPromise = import('sharp')
      .then((mod) => (mod.default ?? (mod as unknown as { default: SharpFn })) as SharpFn)
      .catch((error: unknown) => {
        // 这次没加载上就清掉, 下次导入再试 (例如运行时目录后来才就位)
        sharpPromise = null
        throw error
      })
  }
  return sharpPromise
}

async function decodePages(
  data: Uint8Array,
  options: TiffDecodeOptions,
): Promise<TranscodedPage[]> {
  const maxPages = options.maxPages ?? TRANSCODE_MAX_PAGES
  const maxEdge = options.maxEdge ?? TRANSCODE_MAX_EDGE
  if (data.length === 0) throw new Error('这张 TIFF 是空文件，解不开')
  // 没拷完整的 (后面的页或半页数据不在文件里): 解码库不报错、悄悄少页, 所以转码前自己查
  if (isTiffTruncated(data)) {
    throw new Error('这份 TIFF 不完整（文件可能没拷完），后面的内容读不到；请重新拷贝或重新扫描')
  }

  let sharpFn: SharpFn
  try {
    sharpFn = await (options.loadSharp ?? loadSharp)()
  } catch {
    throw new Error('这台电脑上的安装包里缺少 TIFF 解码组件（sharp）')
  }

  let pageCount: number
  try {
    // pages: 1 只读第一页, 为了拿总页数
    const meta = await sharpFn(data, { pages: 1 }).metadata()
    pageCount = meta.pages ?? 1
  } catch (error) {
    throw new Error(`这张 TIFF 解不开（${errorReason(error)}）`)
  }
  if (pageCount > maxPages) {
    throw new Error(`这张 TIFF 有 ${pageCount} 页，超过了一次最多转 ${maxPages} 页的上限`)
  }

  const pages: TranscodedPage[] = []
  for (let page = 0; page < pageCount; page++) {
    try {
      const { data: jpeg, info } = await sharpFn(data, { page, failOn: 'truncated' })
        .rotate() // 按方向标签自动转正 (sharp 默认不转, 重编码还会把标签丢掉)
        .flatten({ background: '#ffffff' })
        .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: TRANSCODE_JPEG_QUALITY })
        .toBuffer({ resolveWithObject: true })
      pages.push({ jpeg, width: info.width, height: info.height })
    } catch (error) {
      throw new Error(`这张 TIFF 的第 ${page + 1} 页解不开（${errorReason(error)}）`)
    }
  }
  return pages
}

/**
 * 把一份 TIFF 的字节逐页转成 JPEG: 按方向标签自动转正, 透明合成到白底, 长边超过上限才缩。
 * @throws {Error} 中文说明的「解不开 / 太大 / 页数超限 / 缺少组件」
 */
export async function decodeTiffToJpeg(
  data: Uint8Array,
  options: TiffDecodeOptions = {},
): Promise<TranscodedPage[]> {
  const timeoutMs = options.timeoutMs ?? TIFF_DECODE_TIMEOUT_MS
  let timer: NodeJS.Timeout | undefined
  const tooSlow = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(new Error(`这张 TIFF 解不开或太大（超过 ${TIMEOUT_SECONDS} 秒还没转完，已停止）`)),
      timeoutMs,
    )
  })
  try {
    return await Promise.race([decodePages(data, options), tooSlow])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
