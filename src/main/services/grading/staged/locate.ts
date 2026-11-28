// =============================================================
// grading/staged/locate — 版面定位与裁剪几何(纯函数)
//
// 从 staged-pipeline.ts 抽出(batch183):定位 prompt/解析、四边外扩、裁剪坐标
// 回映、多样本取中位 —— 全部无 IO、只依赖编解码工具,单独成文件便于复用与测试;
// staged-pipeline 仍 re-export 这些名字(既有 import 与测试不用改)。
// =============================================================

import type { GradeAnnotationBox, RubricQuestion } from '@shared/types'
import { errText } from '../../../utils/err-text'
import { parseJsonObject } from '../../../utils/json-repair'
import { log } from '../../../utils/logger'
import { parseAnnotationBox } from '../annotation'

// ===== 版面定位 =====

export function buildLocatePrompt(rubric: RubricQuestion[]): string {
  const lines = rubric.map((q) => `- id: ${q.id} | 题目: ${q.title}`).join('\n')
  return [
    '你是试卷版面定位助手。在图片中找到题目清单里每道大题的学生作答区域。',
    '',
    '题目清单:',
    lines,
    '',
    '输出格式(boxes 必须覆盖清单每一个 id):',
    '{"boxes":[{"questionId":"q-1","page":0,"x":0.05,"y":0.3,"w":0.9,"h":0.2}]}',
    '- page 从 0 起,按图片顺序; x/y/w/h 为相对该页宽高的 0–1',
    '- 框住该大题全部小题的作答区域(含小题题号行)',
    '- 宽高宁可偏大,不可截断任何手写作答;跨页的题框主要作答所在页',
    '- 只输出上述 JSON，不要 markdown 代码块标记',
  ].join('\n')
}

/** 解析定位输出;未知题丢弃、同题取首个、坐标经既有钳制;失败返回空 Map(回落整页) */
export function parseLocateResponse(
  text: string,
  rubric: RubricQuestion[],
): Map<string, GradeAnnotationBox> {
  const out = new Map<string, GradeAnnotationBox>()
  try {
    const parsed = parseJsonObject(text)
    const rawBoxes = (parsed as { boxes?: unknown })?.boxes
    if (!Array.isArray(rawBoxes)) return out
    const ids = new Set(rubric.map((q) => q.id))
    for (const raw of rawBoxes) {
      if (typeof raw !== 'object' || raw === null) continue
      const o = raw as Record<string, unknown>
      const questionId = typeof o.questionId === 'string' ? o.questionId : ''
      if (!ids.has(questionId) || out.has(questionId)) continue
      const box = parseAnnotationBox(o.box ?? o)
      if (box) out.set(questionId, box)
    }
  } catch (err) {
    log('warn', 'grading', `locate parse failed: ${errText(err)}`)
  }
  return out
}

// ===== 纯函数: 裁剪几何 =====

/** 四边各外扩 box 边长的 20%(防定位抖动截断作答),钳制在页内 */
export function expandBox(box: GradeAnnotationBox, margin = 0.2): GradeAnnotationBox {
  const w = Math.min(1, box.w * (1 + margin * 2))
  const h = Math.min(1, box.h * (1 + margin * 2))
  const x = Math.min(Math.max(box.x - box.w * margin, 0), Math.max(1 - w, 0))
  const y = Math.min(Math.max(box.y - box.h * margin, 0), Math.max(1 - h, 0))
  return { page: box.page, x, y, w, h }
}

/** 裁剪图内的相对 box → 整页相对 box(线性映射) */
export function mapCropBoxToPage(
  crop: GradeAnnotationBox,
  inner: GradeAnnotationBox,
): GradeAnnotationBox {
  const clamp01 = (n: number) => Math.min(1, Math.max(0, n))
  const x = clamp01(crop.x + inner.x * crop.w)
  const y = clamp01(crop.y + inner.y * crop.h)
  return {
    page: crop.page,
    x,
    y,
    // 防呆: w/h 钳至页内剩余空间(1-x/1-y),否则 x+w 可 >1 批注框出页
    w: Math.min(crop.w * inner.w, 1 - x),
    h: Math.min(crop.h * inner.h, 1 - y),
  }
}

/**
 * 多采样取中位挑选(主观题贴边界复验口径): 样本间最大分差 ≤ tolerance
 * 视为一致,返回首采;否则返回分数居中的样本(并列时取采样原序首个命中者;
 * 调用方固定三采样)。返回的是被选中的原样本,box 仍是裁剪图口径,
 * 由调用方在选定后统一 mapCropBoxToPage 一次。
 */
export function pickMedianSample<T extends { score: number }>(
  samples: T[],
  tolerance = 0,
): T | null {
  if (samples.length === 0) return null
  const first = samples[0]
  if (!first) return null
  if (samples.length === 1) return first
  const scores = samples.map((s) => s.score)
  const spread = Math.max(...scores) - Math.min(...scores)
  if (spread <= tolerance) return first
  const sorted = [...scores].sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  if (median === undefined) return first
  return samples.find((s) => s.score === median) ?? first
}
