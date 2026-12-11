// =============================================================
// grading/image-transcode — 改卷各入口共用的「转成 JPEG」(ADR 0026 第 1、5、7 条)
//
// 导入时把 HEIC / HEIF / TIFF 转成 JPEG: 存进去的是 .jpg、登记的 MIME 是 image/jpeg,
// 下游 (预览、打印、入模) 不用知道原来是什么格式。多页 TIFF 逐页出图, 顺序不变。
// 一次只转一张: HEIC 的 WASM 解码内存几百 MB 起, 几张同时解会把低配机器吃满。
// 各入口先看 isConvertibleImageName (shared/image-formats), 是的话再调这里。
// =============================================================

import { fileExt } from '@shared/image-formats'
import { decodeHeic } from './transcode/heic-decoder'
import { decodeTiffToJpeg } from './transcode/tiff-decoder'
import { errorReason } from './transcode/transcode-shared'

export interface TranscodedImage {
  jpeg: Buffer
  width: number
  height: number
}

export interface TranscodeDeps {
  decodeHeic(data: Uint8Array): Promise<TranscodedImage[]>
  decodeTiff(data: Uint8Array): Promise<TranscodedImage[]>
}

export type TranscodeOptions = Partial<TranscodeDeps> & {
  /**
   * 不看扩展名、直接指定走哪条解码。扩展名不可靠时用
   * (样卷摄取按魔数纠正过来的那一类)。
   */
  format?: 'heic' | 'tiff'
  /**
   * 报错时写的名字; 默认就是 name 的最后一段。
   * 按哪个文件选解码器、跟教师说哪个名字, 不一定是同一个 (试卷导入的逻辑名可以不带扩展名)。
   */
  label?: string
}

const defaultDeps: TranscodeDeps = {
  decodeHeic: async (data) => [await decodeHeic(data)],
  decodeTiff: (data) => decodeTiffToJpeg(data),
}

let queueTail: Promise<unknown> = Promise.resolve()

/** 排在队尾, 前一张转完 (不论成败) 才轮到这一张 */
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = queueTail.then(task, task)
  queueTail = run.catch(() => undefined)
  return run
}

/** 文件名最后一段 (两种分隔符都认, 不依赖当前平台) */
function baseName(name: string): string {
  return name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
}

/**
 * 把一份 HEIC / HEIF / TIFF 的字节转成 JPEG 页。
 * @param name 文件名或路径: 按它的扩展名选解码器, 报错时带上它的文件名
 * @throws {Error} 「<文件名>：<中文原因>」; 不用转的扩展名直接报「不支持的文件类型」
 */
export async function transcodeImageToJpeg(
  data: Uint8Array,
  name: string,
  options: TranscodeOptions = {},
): Promise<TranscodedImage[]> {
  const ext = fileExt(name)
  let decode: (data: Uint8Array) => Promise<TranscodedImage[]>
  if (options.format === 'heic' || ext === '.heic' || ext === '.heif') {
    decode = options.decodeHeic ?? defaultDeps.decodeHeic
  } else if (options.format === 'tiff' || ext === '.tif' || ext === '.tiff') {
    decode = options.decodeTiff ?? defaultDeps.decodeTiff
  } else throw new Error(`不支持的文件类型 ${ext || '(无扩展名)'}（能转的是 HEIC / HEIF / TIFF）`)
  const label = baseName(options.label ?? name)
  return oneAtATime(async () => {
    try {
      return await decode(data)
    } catch (error) {
      throw new Error(`${label}：${errorReason(error)}`)
    }
  })
}
