// =============================================================
// grading/annotation — 卷面批注框解析(纯函数)
//
// 从 grading-pipeline.ts 抽出(batch183):staged 定位与批改结果解析都要用,
// 放在 pipeline 里会让 staged/locate 反向依赖 pipeline(import 环)。
// 校验口径不变:page 为 0..32 整数、w/h>0、其余钳到 0–1。
// =============================================================

import type { GradeAnnotationBox } from '@shared/types'
import { clampUnit } from './prompt-shared'

/** 解析卷面批注框;缺字段/非数字则丢弃(评语仍在右侧展示) */
export function parseAnnotationBox(raw: unknown): GradeAnnotationBox | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const o = raw as Record<string, unknown>
  const page = Number(o.page)
  const x = Number(o.x)
  const y = Number(o.y)
  const w = Number(o.w)
  const h = Number(o.h)
  if (![page, x, y, w, h].every(Number.isFinite)) return undefined
  if (!Number.isInteger(page) || page < 0 || page > 32) return undefined
  if (w <= 0 || h <= 0) return undefined
  return { page, x: clampUnit(x), y: clampUnit(y), w: clampUnit(w), h: clampUnit(h) }
}
