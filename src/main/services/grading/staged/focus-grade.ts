// =============================================================
// grading/staged/focus-grade — 逐题聚焦批改的 prompt 与结果解析(纯函数)
//
// 从 staged-pipeline.ts 抽出(batch189):只做 prompt 组装与模型输出解析,
// 无 IO;staged-pipeline 仍 re-export(既有 import/测试不改)。
// =============================================================

import { markScoreFromSelection } from '@shared/grading-helpers'
import type {
  AiQuestionResult,
  GradingStrictness,
  GradingTaskKind,
  PresetMark,
  RubricQuestion,
} from '@shared/types'
import { parseJsonObject } from '../../../utils/json-repair'
import { parseAnnotationBox, parseDeductions } from '../annotation'
import {
  formatPresetMarks,
  gradingModeLabel,
  kindRules,
  MODE_RULES,
  normalizeGradingMode,
} from '../prompt-shared'

// ===== 逐题聚焦批改 =====

/** 单题聚焦批改 prompt: 该题量规 + 口径规则(给分松紧 + 任务类型) + 单对象 JSON 契约 */
export function buildStagedGradePrompt(
  q: RubricQuestion,
  mode: GradingStrictness,
  kind: GradingTaskKind = 'exam',
): string {
  const m = normalizeGradingMode(mode)
  const hasMarks = (q.presetMarks?.length ?? 0) > 0
  return [
    '你是严格且公正的阅卷教师。图片只包含这一道题(若是整卷,请只批改题目清单指定的这一题)。',
    `题目: ${q.title} | 满分: ${q.fullMark}${
      q.referenceAnswer ? ` | 评分标准: ${q.referenceAnswer.replace(/\s+/g, ' ').trim()}` : ''
    }${formatPresetMarks(q)}`,
    '',
    `批改口径: ${gradingModeLabel(m)}模式`,
    ...MODE_RULES[m],
    ...kindRules(kind),
    '',
    '输出格式(只输出一个 JSON 对象):',
    hasMarks
      ? '{"score":6,"marks":[0,1],"evidence":"依据：学生…","comment":"评语(可选)","deductions":[{"points":2,"reason":"单位未换算"}],"box":{"page":0,"x":0.1,"y":0.4,"w":0.8,"h":0.3}}'
      : '{"score":6,"evidence":"依据：学生…","comment":"评语(可选)","deductions":[{"points":2,"reason":"单位未换算"}],"box":{"page":0,"x":0.1,"y":0.4,"w":0.8,"h":0.3}}',
    '规则:',
    '- score 为数字,取值 [0, 满分],按评分标准的有效分给分,不要凭空加减',
    '- evidence 写一句,引用学生卷面实际作答;字迹不清保守给分并说明',
    '- 未作答 score 给 0,comment 标注「未作答」',
    '- comment 像老师红笔批注: 30 字以内,面向学生;客观题(选择/填空/判断)不要写',
    '- deductions: score < 满分时逐项列出扣分点(points 为正数,合计 ≈ 满分 - score);全对不给',
    '- box 框住该题作答区域(相对所给图片,0–1);宽高宁小勿大,不要框进相邻题',
    ...(hasMarks
      ? [
          '- marks 填选中的评分点序号(可多选); score 必须等于 满分+所选评分点分值之和(钳制到[0,满分])',
        ]
      : []),
    '- 只输出上述 JSON，不要 markdown 代码块标记',
  ].join('\n')
}

/** 解析单题批改输出(支持裸对象/{"question":{}}/questions 数组取首个);失败抛错 */
export function parseStagedGradeResponse(text: string, q: RubricQuestion): AiQuestionResult {
  const parsed = parseJsonObject(text)
  let r = parsed
  const wrapped = (parsed as { questions?: unknown[]; question?: unknown }) ?? {}
  if (Array.isArray(wrapped.questions) && wrapped.questions.length > 0) {
    r = (wrapped.questions[0] ?? {}) as Record<string, unknown>
  } else if (typeof wrapped.question === 'object' && wrapped.question !== null) {
    r = wrapped.question as Record<string, unknown>
  }
  const preset: PresetMark[] = q.presetMarks ?? []
  const appliedMarks = Array.isArray(r.marks)
    ? [
        ...new Set(
          (r.marks as unknown[])
            .map((x) => Number(x))
            .filter((i) => Number.isInteger(i) && i >= 0 && i < preset.length),
        ),
      ].sort((a, b) => a - b)
    : []
  // batch77: score 须为有限数值 — Number(null/''/[]/false)=0 会静默判零分
  // 并过发布门槛;先判类型再钳制,非数值拒绝(评分点选择路径不受影响)。
  let score = typeof r.score === 'number' ? r.score : Number.NaN
  if (appliedMarks.length > 0 && preset.length > 0) {
    score = markScoreFromSelection(q.fullMark, preset, appliedMarks)
  } else if (!Number.isFinite(score)) {
    throw new Error('单题批改输出缺少有效 score')
  } else {
    score = Math.min(Math.max(score, 0), q.fullMark)
  }
  return {
    questionId: q.id,
    score,
    evidence: typeof r.evidence === 'string' ? r.evidence : undefined,
    comment: typeof r.comment === 'string' ? r.comment : undefined,
    appliedMarks: appliedMarks.length > 0 ? appliedMarks : undefined,
    box: parseAnnotationBox(r.box),
    deductions: parseDeductions(r.deductions, q.fullMark, score),
  }
}
