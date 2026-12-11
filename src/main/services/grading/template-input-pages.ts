// =============================================================
// grading/template-input-pages — 套打母版标定的输入 → 页 (ADR 0026 第 5 条)
//
// 样卷图片原样; PDF 栅格化成一页一图; HEIC / TIFF 转成 JPEG 页 (与试卷导入同一个转换入口)。
// 从 template-calibrate 里抽出来: 标定本身要模型、要任务锁, 这一段只想单测「文件进来变成什么页」。
// =============================================================

import path from 'node:path'
import { isConvertibleImageName, PAPER_IMAGE_EXTENSIONS } from '@shared/image-formats'
import { pdfToPageJpegs } from './archive-import'
import { transcodeImageToJpeg } from './image-transcode'

export interface TemplateInputPage {
  buf: Buffer
  mime: string
  name: string
}

const IMAGE_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
}

const stripExt = (name: string): string => name.replace(/\.[a-z0-9]+$/i, '')

/**
 * 一份样卷输入 → 若干页 (还没并入页数上限, 由调用方数)。
 * @throws {Error} 不支持的扩展名
 */
export async function templateInputPages(
  file: string,
  buf: Buffer,
  maxPdfPages: number,
): Promise<TemplateInputPage[]> {
  const ext = path.extname(file).toLowerCase()
  const base = path.basename(file)
  if (ext === '.pdf') {
    return (await pdfToPageJpegs(buf, base, maxPdfPages)).map((jpeg, i) => ({
      buf: jpeg,
      mime: 'image/jpeg',
      name: `${stripExt(base)}-p${i + 1}.jpg`,
    }))
  }
  if (isConvertibleImageName(base)) {
    const pages = await transcodeImageToJpeg(buf, base)
    return pages.map((page, i) => ({
      buf: page.jpeg,
      mime: 'image/jpeg',
      name: pages.length === 1 ? `${stripExt(base)}.jpg` : `${stripExt(base)}-p${i + 1}.jpg`,
    }))
  }
  const mime = IMAGE_MIME[ext]
  if (!mime) {
    throw new Error(
      `不支持的样卷类型 ${ext}(支持 ${[...PAPER_IMAGE_EXTENSIONS, 'heic', 'tif', 'pdf'].join('/')})`,
    )
  }
  return [{ buf, mime, name: base }]
}
