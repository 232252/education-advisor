// =============================================================
// grading/annotation — 卷面批注框解析(纯函数)
//
// 从 grading-pipeline.ts 抽出(batch183):staged 定位与批改结果解析都要用,
// 放在 pipeline 里会让 staged/locate 反向依赖 pipeline(import 环)。
// 校验口径不变:page 为 0..32 整数、w/h>0、其余钳到 0–1。
// =============================================================

import { truncateUtf16Safe } from '@shared/text-truncate'
import type { AiQuestionResult, GradeAnnotationBox } from '@shared/types'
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

/**
 * 解析扣分说明: points 取绝对值(模型偶给负数)、钳到 (0, 满分],
 * reason 非空裁 60 字,最多 8 项;满分题不保留(无扣分可述)。
 * 合计与 满分-score 不一致时不修正 — score 是权威值,扣分项仅作解释。
 */
export function parseDeductions(
  raw: unknown,
  fullMark: number,
  score: number,
): AiQuestionResult['deductions'] {
  if (!Array.isArray(raw)) return undefined
  const out: NonNullable<AiQuestionResult['deductions']> = []
  for (const item of raw.slice(0, 8)) {
    if (typeof item !== 'object' || item === null) continue
    const o = item as Record<string, unknown>
    const pts = Math.abs(Number(o.points))
    const reason = typeof o.reason === 'string' ? o.reason.trim() : ''
    if (!Number.isFinite(pts) || pts <= 0 || reason.length === 0) continue
    out.push({
      points: Math.min(Math.round(pts * 100) / 100, fullMark),
      // batch108: 码点安全截断 — slice(0,60) 劈 emoji 代理对致批注乱码
      reason: truncateUtf16Safe(reason, 60),
    })
  }
  if (out.length === 0 || score >= fullMark) return undefined
  return out
}
