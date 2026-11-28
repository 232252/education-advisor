// =============================================================
// grading/staged/rules — 批次规划 + 规则判分(纯函数)
//
// 从 staged-pipeline.ts 抽出(batch189):分批策略与客观题规则判分是纯计算,
// 与批改编排无关;staged-pipeline 仍 re-export 这些名字(既有 import/测试不改)。
// =============================================================

import { questionKind } from '@shared/grading-helpers'
import type { AiQuestionResult, RubricQuestion } from '@shared/types'
import type { TranscribedItem } from './transcribe'
import { expectedSubCountOf, normalizeObjectiveValue, parseReferenceAnswers } from './transcribe'

// ===== 批次规划 =====

export type StagedBatchKind = 'transcribe' | 'grade'

/** 一个批次 = 一道量规大题;transcribe=转写+规则判分,grade=聚焦批改 */
export interface StagedBatch {
  question: RubricQuestion
  kind: StagedBatchKind
}

/** 题型排序权重: 单选/判断(1) → 多选(2) → 填空(3) → 其他(4);量规序为并列稳定器 */
function batchRank(q: RubricQuestion): number {
  const title = q.title
  if (/多选/.test(title)) return 2
  if (/填空/.test(title)) return 3
  if (/单选|判断/.test(title)) return 1
  if (/选择/.test(title)) return 1 // 泛「选择题」按单选口径(多选一般会写明)
  return 4
}

/**
 * 该题能否走"转写+规则判分": 客观题 + 题名是单选/判断(多选的少选给分
 * 政策因考试而异,交模型按评分标准裁量) + 参考答案能解析出逐小题答案
 * (带题名推导的期望小题数收紧: 部分解析不再静默按缺省对错判分)。
 */
export function isRuleScoreable(q: RubricQuestion): boolean {
  if (questionKind(q) !== 'objective') return false
  if (/多选/.test(q.title)) return false
  if (!/单选|判断|选择/.test(q.title)) return false
  const expected = expectedSubCountOf(q)
  const diag = { skippedSegments: 0 }
  const ref = parseReferenceAnswers(q.referenceAnswer, expected, diag)
  if (!ref) return false
  // batch63: 无期望值时结构化缺口守卫 — 半坏区段/缺号会解析出部分条目,
  // per=满分/ref.size 虚增(错 1 题扣双倍)且缺失小题白送分。
  // 题号必须从 1 连续无洞,且不得有长度对不上被跳过的区段;
  // 有缺口回落模型批改(完整解析/裸序列兜底不受影响)。
  if (expected === undefined) {
    if (diag.skippedSegments > 0) return false
    const nos = [...ref.keys()].sort((a, b) => a - b)
    if (nos[0] !== 1 || nos.some((n, i) => n !== i + 1)) return false
  }
  return true
}

/** 量规 → 批次序列(按题型排序;转写批需参考答案可解析) */
export function planStagedBatches(rubric: RubricQuestion[]): StagedBatch[] {
  return rubric
    .map((question, i) => ({
      question,
      i,
      kind: (isRuleScoreable(question) ? 'transcribe' : 'grade') as StagedBatchKind,
    }))
    .sort((a, b) => batchRank(a.question) - batchRank(b.question) || a.i - b.i)
    .map(({ question, kind }) => ({ question, kind }))
}

export type { TranscribedItem } from './transcribe'

// ===== 规则判分 =====

/** 每小题分值: 优先取评分点里「第N小题」条目的绝对值,否则 满分/小题数。
 *  除法分支返回精确值(前置舍入会让"错 N 题后的总分"在第 2 位小数漂移,
 *  如 10 分 3 小题全错得 0.01);残差由得分处统一 round+clamp 消化,
 *  扣分项展示时才 round 到 2 位。 */
export function perSubQuestionMark(q: RubricQuestion, subCount: number): number {
  for (const m of q.presetMarks ?? []) {
    if (typeof m?.note === 'string' && /第\s*\d+\s*(小题|题|空)/.test(m.note)) {
      const abs = Math.abs(Number(m.points))
      if (Number.isFinite(abs) && abs > 0) return abs
    }
  }
  if (!Number.isInteger(subCount) || subCount <= 0) return q.fullMark
  return q.fullMark / subCount
}

/**
 * batch75: 按小题号解析预设分值表(不均匀分值场景)。
 * 教师写"第1小题2分、第2小题3分"时,逐小题取对应分值;原 perSubQuestionMark
 * 取首条作为全体共用 per → 仅第2小题错也扣 2 分(应 3 分),系统性错分。
 * 返回 小题号→分值绝对值;无「第N小题」条目时返回空 Map(回落均分)。
 */
export function subQuestionMarkMap(q: RubricQuestion): Map<number, number> {
  const map = new Map<number, number>()
  for (const m of q.presetMarks ?? []) {
    if (typeof m?.note !== 'string') continue
    const noMatch = m.note.match(/第\s*(\d+)\s*(小题|题|空)/)
    if (!noMatch?.[1]) continue
    const no = Number(noMatch[1])
    const abs = Math.abs(Number(m.points))
    if (Number.isInteger(no) && no > 0 && Number.isFinite(abs) && abs > 0) {
      map.set(no, abs)
    }
  }
  return map
}

export interface RuleScoreOutcome {
  result: AiQuestionResult
  /** 模型自报读不准的小题号(触发复读复验) */
  uncertainNos: number[]
}

/** 单选/判断规则判分: 逐小题与参考答案严格比对;未作答/读不出按错计 */
export function ruleScoreQuestion(
  q: RubricQuestion,
  ref: Map<number, string>,
  items: TranscribedItem[],
): RuleScoreOutcome {
  // batch63: 题名可推导期望小题数时优先用之 — ref 部分解析(条目不全)
  // 时按 ref.size 算 per 会虚增每题扣分(30/5=6 而真实每小题 3 分)。
  const subCount = expectedSubCountOf(q) ?? ref.size
  const per = perSubQuestionMark(q, subCount)
  // batch75: 不均匀分值按小题号取对应分值,无对应条目回落均分 per
  const markMap = subQuestionMarkMap(q)
  // batch104: 部分标注时未覆盖小题回落「均分」而非首条标注分值 —
  // perSubQuestionMark 取首条「第N小题」绝对值作全体 per,满分6共3小题
  // 仅标"第1小题-4"时第2小题错扣4得2(应扣均分2得4)。有标注但未覆盖
  // 的小题用 fullMark/subCount;完全无标注仍走 per(保持既有口径)。
  const evenShare = Number.isInteger(subCount) && subCount > 0 ? q.fullMark / subCount : q.fullMark
  const fallback = markMap.size > 0 ? evenShare : per
  const byNo = new Map(items.map((i) => [i.no, i]))
  const deductions: NonNullable<AiQuestionResult['deductions']> = []
  const uncertainNos: number[] = []
  let errors = 0
  let totalDeduction = 0
  const refNos = [...ref.keys()].sort((a, b) => a - b)
  for (const no of refNos) {
    const expect = ref.get(no) ?? ''
    const item = byNo.get(no)
    const got = item ? normalizeObjectiveValue(item.value) : ''
    if (got === expect) continue
    errors++
    if (item?.uncertain) uncertainNos.push(no)
    const mark = markMap.get(no) ?? fallback
    totalDeduction += mark
    deductions.push({
      points: Math.round(mark * 100) / 100, // 展示文本舍入到 2 位;score 才是权威值
      reason: got.length > 0 ? `第${no}小题选${got},应为${expect}` : `第${no}小题未作答`,
    })
  }
  const score = Math.min(
    Math.max(Math.round((q.fullMark - totalDeduction) * 100) / 100, 0),
    q.fullMark,
  )
  return {
    result: {
      questionId: q.id,
      score,
      evidence: `按参考答案逐小题比对: ${refNos.length - errors}/${refNos.length} 对`,
      ...(errors > 0 && deductions.length > 0 ? { deductions: deductions.slice(0, 8) } : {}),
    },
    uncertainNos,
  }
}
