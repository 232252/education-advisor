// =============================================================
// image-budget — 送模型的图片体积预算(批改链路读卷面图统一从这里出)
//
// 批改主链路以前把落库原图(单文件上限 25MB、PDF 栅格化到 3508px)直接 base64
// 送模型: 多数服务商单图上限 5–20MB,手机原图 / 600dpi 扫描件超限时整份卷
// failed,报出来还是服务商的英文;低配机器上一张 35MP 的图编成 base64 就是
// 几十 MB 字符串。旁路(样卷识别 / 四点定位)早就统一降采样(media-prep),
// 唯独批改主链路没有。
//
// 口径: 只有超过 AI_IMAGE_MAX_BYTES 的图才重编码(长边 ≤ AI_IMAGE_MAX_EDGE 的
// JPEG),没超的原图逐字节原样送 —— 不改正常卷的输入分辨率。解码 / 重编码失败
// 不阻断: 原图照送,交给服务商的报错兜底(与 media-prep 同口径)。
// 只看字节数、不解码读尺寸: 读尺寸要么整图解码(低配机器上正是要省的那一下),
// 要么另引一套图像库;而「像素超大却压到 4MB 以内」的卷面图很罕见。
// =============================================================

import fsp from 'node:fs/promises'
import type { PaperFile } from '@shared/types'
import { errText } from '../../utils/err-text'
import { log } from '../../utils/logger'
import { gradingService } from './grading-service'
import { toAiJpegBuffer } from './media-prep'

/** 送模型的单图字节上限(低于常见服务商里最紧的 5MB) */
export const AI_IMAGE_MAX_BYTES = 4 * 1024 * 1024
/** 超限时重编码的长边上限 */
export const AI_IMAGE_MAX_EDGE = 4096
/** 第一档仍超限时逐级缩小长边 */
const EDGE_LADDER = [AI_IMAGE_MAX_EDGE, 3072, 2048]

export interface ModelImagePart {
  type: 'image'
  data: string
  mimeType: string
}

/** 是否超过入模体积预算(恰好等于上限不算超) */
export function overImageBudget(byteLength: number): boolean {
  return byteLength > AI_IMAGE_MAX_BYTES
}

/**
 * 一张图过体积预算: 没超 → 原样;超了 → 按长边阶梯重编码,送第一个进预算的。
 * 三级都还超就送最后一级(最小的)结果 —— 总比原图更可能被收。
 * 重编码抛错(损坏的图 / 不支持的格式)→ 原图照送。
 */
export async function fitImageForModel(buf: Buffer, mimeType: string): Promise<ModelImagePart> {
  if (!overImageBudget(buf.byteLength)) return original(buf, mimeType)
  let smallest: Buffer | null = null
  for (const edge of EDGE_LADDER) {
    try {
      const out = await toAiJpegBuffer(buf, edge)
      smallest = out
      if (!overImageBudget(out.byteLength)) {
        return { type: 'image', data: out.toString('base64'), mimeType: 'image/jpeg' }
      }
    } catch (err) {
      log('warn', 'grading', `image budget skipped: ${errText(err)}`)
      return original(buf, mimeType)
    }
  }
  return smallest
    ? { type: 'image', data: smallest.toString('base64'), mimeType: 'image/jpeg' }
    : original(buf, mimeType)
}

function original(buf: Buffer, mimeType: string): ModelImagePart {
  return { type: 'image', data: buf.toString('base64'), mimeType }
}

/**
 * 按存储名读一份试卷的各页,逐页过体积预算,作为送模型的图片 parts。
 * 快改 / 极致两档的整卷读图与极致的默认读图都从这里出;标准 / 双评的整页图
 * (定位、回落整页)同用 fitImageForModel —— 裁剪用的仍是原始像素。
 */
export async function loadPaperImageParts(
  taskId: string,
  files: PaperFile[],
): Promise<ModelImagePart[]> {
  const parts: ModelImagePart[] = []
  for (const f of files) {
    const buf = await fsp.readFile(gradingService.paperFilePath(taskId, f.storedName))
    parts.push(await fitImageForModel(buf, f.mime))
  }
  return parts
}
