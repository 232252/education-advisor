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
import { dualTolerance, questionKind } from '@shared/grading-helpers'
import type {
  AiGradeResult,
  AiQuestionResult,
  GradeAnnotationBox,
  GradingPaper,
  GradingTask,
} from '@shared/types'
import { errText } from '../../utils/err-text'
import { log } from '../../utils/logger'
import { isGradingParseError } from './grading-pipeline'
import { gradingService } from './grading-service'
import { fitImageForModel, type ModelImagePart } from './image-budget'
import { completeGradingCall } from './llm-call'
import { buildStagedGradePrompt, parseStagedGradeResponse } from './staged/focus-grade'
import {
  buildLocatePrompt,
  expandBox,
  mapCropBoxToPage,
  parseLocateResponse,
  pickMedianSample,
} from './staged/locate'
import { planStagedBatches, ruleScoreQuestion } from './staged/rules'
import type { TranscribedItem } from './staged/transcribe'
import {
  buildTranscribePrompt,
  expectedSubCountOf,
  parseReferenceAnswers,
  parseTranscribeResponse,
} from './staged/transcribe'

// batch189: 逐题聚焦批改 prompt/解析移至 ./staged/focus-grade,此处 re-export 保持兼容
export {
  buildStagedGradePrompt,
  parseStagedGradeResponse,
} from './staged/focus-grade'
// batch183: 定位/几何纯函数移至 ./staged/locate,此处 re-export 保持兼容
export {
  buildLocatePrompt,
  expandBox,
  mapCropBoxToPage,
  parseLocateResponse,
  pickMedianSample,
} from './staged/locate'
export type { RuleScoreOutcome, StagedBatch, StagedBatchKind } from './staged/rules'
// batch189: 批次规划/规则判分移至 ./staged/rules,此处 re-export 保持兼容
export {
  isRuleScoreable,
  perSubQuestionMark,
  planStagedBatches,
  ruleScoreQuestion,
  subQuestionMarkMap,
} from './staged/rules'
// batch184: 参考答案解析/转写纯函数移至 ./staged/transcribe,此处 re-export 保持兼容
export {
  buildTranscribePrompt,
  expectedSubCountOf,
  normalizeObjectiveValue,
  parseReferenceAnswers,
  parseTranscribeResponse,
} from './staged/transcribe'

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
  /** 过了入模体积预算的整页图(首模型填充;超大的页不必为第二模型再编一遍) */
  fullParts?: ModelImagePart[]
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
  // 整页图送模型前过入模体积预算;裁剪用的仍是上面的原始像素
  const fullParts =
    opts.shared?.fullParts ??
    (await Promise.all(
      pages.map((buf, i) => fitImageForModel(buf, paper.files[i]?.mime ?? 'image/jpeg')),
    ))
  if (opts.shared) opts.shared.fullParts = fullParts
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
            buildStagedGradePrompt(q, task.gradingMode ?? 'normal', task.kind),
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
