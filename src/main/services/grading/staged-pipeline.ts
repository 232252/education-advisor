import type { Api, Message, Model } from '@main/services/llm-contracts'
// =============================================================
// Staged Pipeline — 分阶段批改(标准档/双评档的执行引擎)
// 流程: 版面定位(一次) → 按题裁剪(外扩防截断) → 分题型分批批改
//   (单选/判断=转写+规则判分,其余=逐题聚焦批改) → 条件复验
//   (字迹不清复读/主观题贴边界二次采样,分歧取中位)。
// 设计依据: docs/research/2026-09-15-staged-grading-pipeline-research.md
//   - 输出预算按批配给(整卷一次调用的 8192 挤兑是准确率下降主因)
//   - 裁剪图 token≈整页 1/8~1/10,聚焦输入换认读精度
//   - 客观题"只转写不判分",判分由规则比对完成(错误清零)
// 纯函数(规划/解析/判分/几何)单独导出以便测试。
// =============================================================

import fsp from 'node:fs/promises'
import { dualTolerance, markScoreFromSelection, questionKind } from '@shared/grading-helpers'
import type {
  AiGradeResult,
  AiQuestionResult,
  GradeAnnotationBox,
  GradingPaper,
  GradingStrictness,
  GradingTask,
  PresetMark,
  RubricQuestion,
} from '@shared/types'
import { errText } from '../../utils/err-text'
import { parseJsonObject } from '../../utils/json-repair'
import { log } from '../../utils/logger'
import { isGradingParseError, parseAnnotationBox, parseDeductions } from './grading-pipeline'
import { gradingService } from './grading-service'
import { completeGradingCall } from './llm-call'
import {
  formatPresetMarks,
  gradingModeLabel,
  MODE_RULES,
  normalizeGradingMode,
} from './prompt-shared'
import {
  buildLocatePrompt,
  expandBox,
  mapCropBoxToPage,
  parseLocateResponse,
  pickMedianSample,
} from './staged/locate'
import type { TranscribedItem } from './staged/transcribe'
import {
  buildTranscribePrompt,
  expectedSubCountOf,
  normalizeObjectiveValue,
  parseReferenceAnswers,
  parseTranscribeResponse,
} from './staged/transcribe'

// ===== 纯函数: 批次规划 =====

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

export type { TranscribedItem } from './staged/transcribe'
// batch184: 参考答案解析/转写纯函数移至 ./staged/transcribe,此处 re-export 保持兼容
export {
  buildTranscribePrompt,
  expectedSubCountOf,
  normalizeObjectiveValue,
  parseReferenceAnswers,
  parseTranscribeResponse,
} from './staged/transcribe'

// ===== 纯函数: 规则判分 =====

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

// ===== 纯函数: 逐题聚焦批改 =====

/** 单题聚焦批改 prompt: 该题量规 + 口径规则 + 单对象 JSON 契约 */
export function buildStagedGradePrompt(q: RubricQuestion, mode: GradingStrictness): string {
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

// batch183: 定位/几何纯函数移至 ./staged/locate,此处 re-export 保持既有 import 兼容
export {
  buildLocatePrompt,
  expandBox,
  mapCropBoxToPage,
  parseLocateResponse,
  pickMedianSample,
} from './staged/locate'

// ===== 编排(有状态) =====

/** 批次进度回调(渲染层 stage 进度条) */
export interface StagedStageInfo {
  label: string
  index: number
  total: number
}

export interface GradePaperStagedOptions {
  task: GradingTask
  paperId: string
  model: Model<Api>
  apiKey: string
  signal: AbortSignal
  /** 同模型条件复验(标准档 true;双评档 false,由跨模型比对替代) */
  selfVerify?: boolean
  onStage?: (info: StagedStageInfo) => void
  /**
   * 双评共享上下文(同卷两模型复用页缓存与一次 locate): 几何定位与读盘
   * 不是评分判断,共享不损双评独立性;两个模型各自的 grade/transcribe
   * 调用照常独立计数。由调用方(dual 分支)创建并先后传入两次调用。
   */
  shared?: StagedSharedContext
}

/** 双评共享上下文: 首个模型读盘/定位后填充,第二模型直接复用 */
export interface StagedSharedContext {
  /** 页图缓存(与 paper.files 同序;首模型读盘填充) */
  pages?: Buffer[]
  /** locate 结果(questionId → box;母版模板复用或首模型定位成功后填充) */
  boxes?: Map<string, GradeAnnotationBox>
}

/** 用 @napi-rs/canvas 按整页相对 box 裁剪(只缩不放,长边≤2200px);失败返回 null 回落整页 */
async function cropPaperImage(buf: Buffer, box: GradeAnnotationBox): Promise<Buffer | null> {
  try {
    const { loadImage, createCanvas } = await import('@napi-rs/canvas')
    const img = await loadImage(buf)
    const x = Math.max(0, Math.min(img.width - 1, Math.floor(img.width * box.x)))
    const y = Math.max(0, Math.min(img.height - 1, Math.floor(img.height * box.y)))
    const w = Math.max(1, Math.min(img.width - x, Math.floor(img.width * box.w)))
    const h = Math.max(1, Math.min(img.height - y, Math.floor(img.height * box.h)))
    const scale = Math.min(1, 2200 / Math.max(w, h))
    const outW = Math.max(1, Math.floor(w * scale))
    const outH = Math.max(1, Math.floor(h * scale))
    const canvas = createCanvas(outW, outH)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, outW, outH)
    ctx.drawImage(img, x, y, w, h, 0, 0, outW, outH)
    return canvas.toBuffer('image/jpeg', 90)
  } catch (err) {
    log('warn', 'grading', `crop skipped: ${errText(err)}`)
    return null
  }
}

interface UsageAcc {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/**
 * 分阶段批改一份试卷:
 * 定位(1 次) → 裁剪(本地) → 逐题批次(转写+规则判分 / 聚焦批改)
 * → 条件复验(uncertain 复读 / 主观题贴边界二采三采取中位)。
 * 任何批次重试一次后仍失败 → 抛错(该卷 failed);中止即时抛出。
 */
export async function gradePaperStaged(opts: GradePaperStagedOptions): Promise<AiGradeResult> {
  const { task, paperId, model, apiKey, signal, selfVerify = true, onStage } = opts
  const paper: GradingPaper | undefined = task.papers.find((p) => p.id === paperId)
  if (!paper) throw new Error(`试卷不存在: ${paperId}`)
  if (paper.files.length === 0) throw new Error('该试卷没有扫描件')

  // 页图: 双评共享缓存优先(第二模型免读盘),否则读盘并写回共享上下文
  const pages =
    opts.shared?.pages ??
    (await Promise.all(
      paper.files.map((f) => fsp.readFile(gradingService.paperFilePath(task.id, f.storedName))),
    ))
  if (opts.shared) opts.shared.pages = pages
  const fullParts = pages.map((buf, i) => ({
    type: 'image' as const,
    data: buf.toString('base64'),
    mimeType: paper.files[i]?.mime ?? 'image/jpeg',
  }))
  const batches = planStagedBatches(task.rubric)
  const stageTotal = 1 + batches.length
  const usage: UsageAcc = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

  /** 单次模型调用(文本抽取+用量累计) */
  async function call(
    systemPrompt: string,
    parts: Array<{ type: 'image'; data: string; mimeType: string }>,
    userText: string,
    maxTokens: number,
  ): Promise<string> {
    if (signal.aborted) throw new Error('已中止')
    const messages: Message[] = [
      {
        role: 'user',
        content: [...parts, { type: 'text' as const, text: userText }],
        timestamp: Date.now(),
      },
    ]
    const assistant = await completeGradingCall(
      model,
      { systemPrompt, messages },
      {
        apiKey,
        maxTokens,
        signal,
        cacheRetention: 'short',
        sessionId: `grading:${task.id}`,
      },
    )
    if (assistant.stopReason === 'aborted') throw new Error('已中止')
    const u = assistant.usage
    if (u) {
      usage.input += u.input
      usage.output += u.output
      usage.cacheRead += u.cacheRead || 0
      usage.cacheWrite += u.cacheWrite || 0
    }
    return (assistant.content ?? [])
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
  }

  /** 调用+解析重试一次(仅传输类瞬时失败);中止与解析类错误直接上抛——
   * 解析类错误(isGradingParseError,与 regrade 外层同一分类器)重试大概率
   * 原样复现,徒增一次全量输入词耗 */
  async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      if (signal.aborted || errText(err).includes('已中止')) throw err
      if (isGradingParseError(err)) throw err
      return await fn()
    }
  }

  // 1) 版面定位(失败回落整页,不阻断):
  //    优先级 双评共享缓存 → 母版模板复用 → 逐卷 locate。
  //    模板复用条件: overlayTemplate.boxes 覆盖全部量规题且该卷页数与
  //    标定页数一致——同版式全班卷的作答区坐标可复用(省每卷一次全页
  //    图输入);任一条件不满足回落逐卷 locate。
  onStage?.({ label: '定位每题作答区域', index: 1, total: stageTotal })
  let boxes = new Map<string, GradeAnnotationBox>()
  const templateBoxes = task.overlayTemplate?.boxes
  const templatePages = task.overlayTemplate?.files.length ?? 0
  const templateUsable =
    templateBoxes !== undefined &&
    templatePages > 0 &&
    paper.files.length === templatePages &&
    task.rubric.every((q) => {
      const b = templateBoxes[q.id]
      return (
        b !== undefined &&
        Number.isFinite(b.x) &&
        Number.isFinite(b.w) &&
        b.w > 0 &&
        // 防呆: box.page 必须在卷页数内,否则裁到不存在的页(模型可能输出越界页号)
        Number.isInteger(b.page) &&
        b.page >= 0 &&
        b.page < paper.files.length
      )
    })
  if (opts.shared?.boxes && opts.shared.boxes.size > 0) {
    boxes = opts.shared.boxes
  } else if (templateUsable && templateBoxes) {
    for (const q of task.rubric) {
      const b = templateBoxes[q.id]
      if (b) boxes.set(q.id, b)
    }
    log('info', 'grading', `locate reused overlay template: ${task.id}/${paperId}`)
  } else {
    try {
      const text = await withRetry(() =>
        call(
          buildLocatePrompt(task.rubric),
          fullParts,
          '请定位每道大题的作答区域，只输出 JSON。',
          2048,
        ),
      )
      boxes = parseLocateResponse(text, task.rubric)
    } catch (err) {
      if (signal.aborted || errText(err).includes('已中止')) throw err
      log('warn', 'grading', `locate failed (fallback to full pages): ${paperId}: ${errText(err)}`)
    }
  }
  // 定位成功(含模板复用)写回共享上下文,双评第二模型免再定位
  if (opts.shared && !opts.shared.boxes && boxes.size > 0) opts.shared.boxes = boxes

  // 2) 逐题裁剪(本地,零调用)
  const cropByQuestion = new Map<string, { buf: Buffer; box: GradeAnnotationBox }>()
  for (const q of task.rubric) {
    const box = boxes.get(q.id)
    if (!box) continue
    const pageIdx = Math.min(Math.max(box.page, 0), pages.length - 1)
    const expanded = expandBox(box)
    const jpeg = await cropPaperImage(pages[pageIdx], expanded)
    if (jpeg) cropByQuestion.set(q.id, { buf: jpeg, box: expanded })
  }

  // 3) 分批批改
  const results: AiQuestionResult[] = []
  const rubricOrder = task.rubric.map((q) => q.id)
  for (const [bi, batch] of batches.entries()) {
    if (signal.aborted) throw new Error('已中止')
    const q = batch.question
    const crop = cropByQuestion.get(q.id)
    const parts = crop
      ? [{ type: 'image' as const, data: crop.buf.toString('base64'), mimeType: 'image/jpeg' }]
      : fullParts
    onStage?.({ label: `批改 ${q.title}`, index: bi + 2, total: stageTotal })

    if (batch.kind === 'transcribe') {
      const ref = parseReferenceAnswers(q.referenceAnswer, expectedSubCountOf(q))
      if (!ref) continue // 规划后仍解析不出(理论不可达):跳过,末尾校验兜底
      const readOnce = (): Promise<TranscribedItem[]> =>
        withRetry(async () =>
          parseTranscribeResponse(
            await call(
              buildTranscribePrompt(q, ref.size),
              parts,
              '请逐小题读出学生作答，只输出 JSON。',
              1024,
            ),
          ),
        )
      let items = await readOnce()
      let outcome = ruleScoreQuestion(q, ref, items)
      // 条件复验: 只对模型自报读不准的小题复读一次,复读结果覆盖原读法
      if (selfVerify && outcome.uncertainNos.length > 0) {
        try {
          const secondText = await call(
            buildTranscribePrompt(q, ref.size),
            parts,
            `请再次仔细认读第 ${outcome.uncertainNos.join('、')} 小题的学生作答，只输出 JSON。`,
            512,
          )
          const second = parseTranscribeResponse(secondText)
          const secondByNo = new Map(second.map((i) => [i.no, i]))
          const merged = items
            .map((i) =>
              outcome.uncertainNos.includes(i.no) && secondByNo.has(i.no)
                ? (secondByNo.get(i.no) as TranscribedItem)
                : i,
            )
            .filter((i) => !outcome.uncertainNos.includes(i.no) || secondByNo.has(i.no))
          for (const no of outcome.uncertainNos) {
            if (!merged.some((i) => i.no === no) && secondByNo.has(no)) {
              merged.push(secondByNo.get(no) as TranscribedItem)
            }
          }
          items = merged
          outcome = ruleScoreQuestion(q, ref, items)
        } catch (err) {
          log('warn', 'grading', `transcribe re-read failed: ${q.id}: ${errText(err)}`)
        }
      }
      // 复验后仍读不准(selfVerify 复读覆盖后重判仍 uncertain,或复验失败
      // 保留首轮): 判分照常采信,标 medium 登记待复核(参考包 M 级口径)
      results.push({
        ...outcome.result,
        box: boxes.get(q.id),
        ...(outcome.uncertainNos.length > 0 ? { confidence: 'medium' as const } : {}),
      })
      continue
    }

    // 聚焦批改批(主观/填空/多选/未解析客观)
    const gradeOnce = (): Promise<AiQuestionResult> =>
      withRetry(async () =>
        parseStagedGradeResponse(
          await call(
            buildStagedGradePrompt(q, task.gradingMode ?? 'normal'),
            parts,
            '请批改这道题，只输出 JSON。',
            Math.min(4096, model.maxTokens || 4096),
          ),
          q,
        ),
      )
    let result = await gradeOnce()
    // 条件复验: 主观题 0/满分边界(高风险给分)二次采样,分歧大取三采中位。
    // 触发只看 score;box 映射统一后置,复验选中二/三采时以其原始裁剪图
    // 坐标为基准,不再出现"中位落在非首采时 box 未映射"的口径漂移。
    if (
      selfVerify &&
      questionKind(q) === 'subjective' &&
      (result.score <= 0 || result.score >= q.fullMark)
    ) {
      try {
        const second = await gradeOnce()
        if (Math.abs(second.score - result.score) > dualTolerance(q.fullMark)) {
          const third = await gradeOnce()
          const picked = pickMedianSample([result, second, third])
          if (picked) {
            result = {
              ...picked,
              evidence: `${(picked.evidence ?? '').slice(0, 160)}(复验取中位)`,
              // 分歧大到要三采取中位: 采信中位分但登记待复核
              confidence: 'medium' as const,
            }
          }
        }
      } catch (err) {
        log('warn', 'grading', `boundary verify failed: ${q.id}: ${errText(err)}`)
      }
    }
    // box 坐标换算(选定后统一一次): 裁剪图内的相对 box → 整页;
    // 无裁剪时模型 box 已是整页口径
    if (crop) {
      result = {
        ...result,
        box: mapCropBoxToPage(crop.box, result.box ?? { page: 0, x: 0, y: 0, w: 1, h: 1 }),
      }
    }
    results.push(result)
  }

  // 按量规序输出;缺失题(理论不可达)由 saveAiResult 按量规校验兜底
  const ordered = rubricOrder
    .map((id) => results.find((r) => r.questionId === id))
    .filter((r): r is AiQuestionResult => r !== undefined)
  if (ordered.length === 0) throw new Error('分阶段批改没有产出任何题目结果')
  return {
    questions: ordered,
    totalScore: ordered.reduce((sum, r) => sum + r.score, 0),
    model: { provider: model.provider, model: model.id },
    usage: {
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead || undefined,
      cacheWrite: usage.cacheWrite || undefined,
    },
    finishedAt: new Date().toISOString(),
  }
}
