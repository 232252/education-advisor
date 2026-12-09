import type { Api, Message, Model } from '@main/services/llm-contracts'
// =============================================================
// Grading Pipeline — AI 批改执行管线
// 每份试卷一次视觉模型调用: 量规(题目/满分/评分标准)进 system prompt,
// 试卷扫描件(图片)以 ImageContent 直接送入,要求严格 JSON 输出,
// 解析+修复+越界钳制后经 gradingService.saveAiResult 落库。
// 进度经 IPC_GRADING_PROGRESS 推渲染层;per-task AbortController 中止。
// 纯函数(prompt 构造/解析/模型解析)单独导出以便测试。
// =============================================================

import { getEnvApiKey } from '@earendil-works/pi-ai/compat'
import {
  collectGradingAttention,
  isHomeworkTask,
  markScoreFromSelection,
  mergeDualResults,
  normalizeGradingStrategy,
  questionKind,
  type StudentCandidate,
} from '@shared/grading-helpers'
import * as IPC from '@shared/ipc-channels'
import type {
  AiGradeResult,
  AiQuestionResult,
  GradingPaper,
  GradingStrategy,
  GradingStrictness,
  GradingTask,
  GradingTaskKind,
  RubricQuestion,
  UnifiedSettings,
} from '@shared/types'
import type { BrowserWindow } from 'electron'
import { invalidateOnExamsWrite, invalidateOnGradesWrite } from '../../ipc/academic/cache'
import { sendToRenderer } from '../../ipc/broadcast'
import { errText } from '../../utils/err-text'
import { log } from '../../utils/logger'
import { getDshCurrentRoute } from '../dsh/dsh-model-settings'
import { keystoreService } from '../keystore-service'
import { KEYLESS_PROVIDERS } from '../ollama/constants'
import { resolveModel } from '../pi-ai/model-utils'
import { settingsService } from '../settings-service'
import { parseAnnotationBox, parseDeductions } from './annotation'
import { buildCompletedEvent, emitGradingCompleted, generateExamSummary } from './completion'
import { gradePaperExtreme } from './extreme-pipeline'
import { gradingService } from './grading-service'
import { draftHomeworkRubric, generateHomeworkNotes } from './homework'
import { loadPaperImageParts } from './image-budget'
import { completeGradingCall } from './llm-call'
import { parseLlmJson } from './llm-json'
import { extractAssistantResult } from './llm-message'
import {
  formatPresetMarks,
  gradingModeLabel,
  kindRules,
  MODE_RULES,
  normalizeGradingMode,
} from './prompt-shared'
import { acquireTaskRun, releaseTaskRun } from './run-guard'
import { gradePaperStaged, type StagedSharedContext, type StagedStageInfo } from './staged-pipeline'

/** 单份试卷批改的输出 token 上限(逐题 JSON+box+批注;每题都出 box 后上调) */
const GRADING_MAX_TOKENS = 8192

/**
 * fast 档输出预算自适应: 量规超过 8 题的部分每题 +512(逐题 JSON+box+批注
 * 的实际体积),仍被 model.maxTokens 钳制——防输出截断→缺题→saveAiResult
 * 拒绝→整卷 failed→重跑的真浪费。测试见 grading-pipeline.test.ts。
 */
export function fastGradeMaxTokens(rubricCount: number, modelMaxTokens?: number): number {
  const n = Number.isFinite(rubricCount) && rubricCount > 0 ? Math.floor(rubricCount) : 0
  const budget = GRADING_MAX_TOKENS + 512 * Math.max(0, n - 8)
  return modelMaxTokens && modelMaxTokens > 0 ? Math.min(budget, modelMaxTokens) : budget
}

// ===== 重试口径: 错误分类(staged withRetry 与 regrade 外层共用) =====

/**
 * 解析类错误消息(批改/转写/定位输出无法解析成有效结果,含落库校验拒绝)。
 * 这类错误重试大概率原样复现(同一模型对同一输入),徒增一次全量输入
 * 词耗——staged-pipeline 的 withRetry 与 regradePapers 外层 for attempt<2
 * 共用 isGradingParseError: 命中即直接上抛,不再消耗重试次数。
 */
const PARSE_ERROR_MESSAGES = [
  '批改输出不是有效 JSON',
  '批改输出缺少 questions 数组',
  '批改输出没有可识别的题目得分',
  '输出不是 JSON 对象',
  '转写输出没有可用的小题作答',
  '单题批改输出缺少有效 score',
  '分阶段批改没有产出任何题目结果',
  'AI 结果缺少量规题目',
  'AI 结果含未知题目',
  'AI 分数越界',
  '双评第二模型结果含未知题目',
  '双评第二模型分数越界',
] as const

/** 是否解析类错误(传输/中止类返回 false,照常走重试) */
export function isGradingParseError(err: unknown): boolean {
  const msg = errText(err)
  return PARSE_ERROR_MESSAGES.some((m) => msg.includes(m))
}

/** 批改进度事件负载(主→渲染) */
export interface GradingProgressPayload {
  taskId: string
  phase: 'start' | 'identify' | 'stage' | 'graded' | 'failed' | 'done'
  /** 当前/刚完成的试卷 */
  paperId?: string
  studentName?: string
  index?: number
  total?: number
  /** phase=graded: 本份得分; phase=failed: 错误; phase=done: 汇总 */
  score?: number
  error?: string
  gradedCount?: number
  failedCount?: number
  aborted?: boolean
  /** phase=failed / done: 失败的是「AI 拟定作业标准」这一步(任务回到就绪),不是某一份卷 */
  prepare?: boolean
  /** phase=stage: 分阶段批改的当前批次(如「定位每题作答区域」「批改 三、计算题」) */
  stage?: string
  stageIndex?: number
  stageTotal?: number
}

// ===== 纯函数(测试覆盖) =====

/** 模型是否接受图像输入 */
export function isVisionModel(model: Model<Api>): boolean {
  return Array.isArray(model.input) && model.input.includes('image')
}

/**
 * 解析批改用的 provider/model:
 * settings.grading 显式配置优先;否则跟随当前模型(dsh 的 agent-default-model,
 * 对话选择器与模型页写入的都是它);没有当前模型时才退回旧设置的高质量模型 → 默认模型。
 * 以前这条回退链只看旧设置的双槽位:教师换了当前模型之后批改仍用旧的「高质量模型」。
 */
export function resolveGradingModelIds(
  settings: Pick<UnifiedSettings, 'grading' | 'models'>,
  currentRoute: { provider?: string; model?: string } | null = getDshCurrentRoute(),
): {
  providerId: string
  modelId: string
} {
  if (settings.grading?.provider && settings.grading?.model) {
    return { providerId: settings.grading.provider, modelId: settings.grading.model }
  }
  // 只写了一半的路由不算(对话那边同样不认)
  if (currentRoute?.provider && currentRoute.model) {
    return { providerId: currentRoute.provider, modelId: currentRoute.model }
  }
  const m = settings.models
  return {
    providerId: m.defaultProvider,
    modelId: m.highQualityModel || m.defaultModel,
  }
}

/** 双评第二模型: settings.grading.provider2/model2 显式配置;未配置返回 null */
export function resolveSecondaryGradingModelIds(
  settings: Pick<UnifiedSettings, 'grading'>,
): { providerId: string; modelId: string } | null {
  const g = settings.grading
  if (g?.provider2 && g?.model2) return { providerId: g.provider2, modelId: g.model2 }
  return null
}

/** 构造批改 system prompt: 量规 + 批改口径 + 严格 JSON 契约(红笔痕迹口径); 日常作业另加作业口径 */
export function buildGradingPrompt(
  rubric: RubricQuestion[],
  mode: GradingStrictness = 'normal',
  kind: GradingTaskKind = 'exam',
): string {
  // 历史任务/手改 JSON 可能缺字段或带非法值 — 一律回落正常口径
  const m = normalizeGradingMode(mode)
  const rubricLines = rubric
    .map(
      (q) =>
        `- id: ${q.id} | 题目: ${q.title} | 题类: ${
          questionKind(q) === 'objective' ? '客观' : '主观'
        } | 满分: ${q.fullMark}${
          q.referenceAnswer ? ` | 评分标准: ${q.referenceAnswer.replace(/\s+/g, ' ').trim()}` : ''
        }${formatPresetMarks(q)}`,
    )
    .join('\n')
  const hasMarks = rubric.some((q) => (q.presetMarks?.length ?? 0) > 0)
  return [
    '你是严格且公正的阅卷教师。按量规逐题批改图片中的试卷。',
    '只输出一个 JSON 对象，不要解释、不要 markdown、不要在 JSON 前后加字。',
    '',
    '量规（每题独立给分）:',
    rubricLines,
    '',
    `批改口径: ${gradingModeLabel(m)}模式`,
    ...MODE_RULES[m],
    ...kindRules(kind),
    '',
    '输出格式（questions 必须覆盖量规每一个 id）:',
    hasMarks
      ? '{"questions":[{"questionId":"q-1","score":25,"confidence":"high","marks":[0,1],"evidence":"依据：学生第4题答案与评分标准…","comment":"评语(可选)","deductions":[{"points":2,"reason":"单位未换算"}],"box":{"page":0,"x":0.1,"y":0.4,"w":0.35,"h":0.12}}]}'
      : '{"questions":[{"questionId":"q-1","score":25,"confidence":"high","evidence":"依据：学生第4题答案与评分标准…","comment":"评语(可选)","deductions":[{"points":2,"reason":"单位未换算"}],"box":{"page":0,"x":0.1,"y":0.4,"w":0.35,"h":0.12}}]}',
    '规则:',
    '- score 为数字，取值 [0, 该题满分]，按评分标准的有效分给分，不要凭空加减',
    '- evidence 写一句即可，引用学生卷面实际作答；字迹不清时保守给分并在 comment 说明',
    '- confidence 写这一题给分的把握，只能是 high / medium / low 之一：high = 作答清晰可辨、对照评分标准可以确定；medium = 字迹不清、作答不完整或评分标准不够具体，给分可能有争议；low = 作答无法辨认，或与评分标准难以对应，给分主要靠推测。凡按规则「字迹不清保守给分」的题不得写 high',
    '- 全卷未作答的题 score 给 0 并在 comment 标注「未作答」',
    '- comment 像老师的红笔批注: 仅主观题(简答/计算/作文等)填写，30 字以内，面向学生，写清错因或给一句鼓励；客观题(选择/填空/判断)不要写 comment',
    '- deductions 扣分说明: 凡 score < 满分的题都要给，逐项列出扣分点；points 为该处扣掉的分数(正数，所有项合计 ≈ 满分 - score)，reason 一句话写清扣分原因(20 字以内，面向学生)；全对的题不要给 deductions',
    '- box 每题都要给: 框住该题作答区域，全对的题也要给（打勾定位用）；宽高宁小勿大，不要把相邻题目的作答一起框进来',
    '- box: page 从 0 起; x/y/w/h 为相对页宽高的 0–1。不确定位置也给个大概，不要省略',
    ...(hasMarks
      ? [
          '- 有评分点的题目: marks 填选中的评分点序号(可多选); score 必须等于 满分+所选评分点分值之和(钳制到[0,满分])',
        ]
      : []),
    '- 只输出上述 JSON，不要 markdown 代码块标记',
  ].join('\n')
}

/**
 * 置信度: 只在模型给出 low / medium 时落库(缺省即高置信,与标准档只在
 * 不确定时写 medium 同口径)。大小写宽容;未知取值、非字符串一律当作没给。
 */
export function parseQuestionConfidence(v: unknown): AiQuestionResult['confidence'] {
  if (typeof v !== 'string') return undefined
  const c = v.toLowerCase()
  return c === 'low' || c === 'medium' ? c : undefined
}

/**
 * 解析模型返回的 JSON 为逐题结果:
 * 剥代码围栏 → JSON.parse → 截取首尾大括号重试(散文包裹) → 修复解析(截断/尾逗号);
 * 未知题目丢弃、越界分数钳制到 [0, 满分]；
 * 至少需一个有效题目，否则抛错(触发该份试卷失败路径)。
 */
export function parseGradeResponse(
  text: string,
  rubric: RubricQuestion[],
): { questions: AiQuestionResult[]; totalScore: number } {
  const rubricById = new Map(rubric.map((q) => [q.id, q]))
  // batch144: 容错解析阶梯(剥围栏→JSON→大括号截取→修复解析)统一到 llm-json,
  // 与卷面识别/量规细化共用同一份;错误文案按功能语义传入(教师可见)。
  const parsed = parseLlmJson(text, '批改输出')
  const rawQuestions = (parsed as { questions?: unknown })?.questions
  if (!Array.isArray(rawQuestions)) {
    throw new Error('批改输出缺少 questions 数组')
  }
  const questions: AiQuestionResult[] = []
  for (const raw of rawQuestions) {
    if (typeof raw !== 'object' || raw === null) continue
    const r = raw as Record<string, unknown>
    const questionId = typeof r.questionId === 'string' ? r.questionId : ''
    const qdef = rubricById.get(questionId)
    if (!qdef) continue // 未知题目: 丢弃
    const full = qdef.fullMark
    const preset = qdef.presetMarks ?? []
    const appliedMarks = Array.isArray(r.marks)
      ? [
          ...new Set(
            r.marks
              .map((x) => Number(x))
              .filter((i) => Number.isInteger(i) && i >= 0 && i < preset.length),
          ),
        ].sort((a, b) => a - b)
      : []
    // batch77: score 须为有限数值 — Number(null/''/[]/false)=0 会静默判零分;
    // 先判类型再钳制,非数值丢弃该题(评分点选择路径不受影响)。
    let score = typeof r.score === 'number' ? r.score : Number.NaN
    if (appliedMarks.length > 0 && preset.length > 0) {
      score = markScoreFromSelection(full, preset, appliedMarks)
    } else if (!Number.isFinite(score)) {
      continue
    } else {
      score = Math.min(Math.max(score, 0), full) // 钳制到 [0, 满分]
    }
    questions.push({
      questionId,
      score,
      confidence: parseQuestionConfidence(r.confidence),
      evidence: typeof r.evidence === 'string' ? r.evidence : undefined,
      comment: typeof r.comment === 'string' ? r.comment : undefined,
      appliedMarks: appliedMarks.length > 0 ? appliedMarks : undefined,
      box: parseAnnotationBox(r.box),
      deductions: parseDeductions(r.deductions, full, score),
    })
  }
  if (questions.length === 0) {
    throw new Error('批改输出没有可识别的题目得分')
  }
  // 同题多次出现以最后一次为准(防模型重复输出)
  const dedup = new Map(questions.map((q) => [q.questionId, q]))
  const finalQuestions = [...dedup.values()]
  return {
    questions: finalQuestions,
    totalScore: finalQuestions.reduce((sum, q) => sum + q.score, 0),
  }
}

// batch183: parseAnnotationBox 移至 ./annotation(无 IO 纯函数),此处 re-export 保持既有 import 兼容
export { parseAnnotationBox, parseDeductions } from './annotation'

/** 读取试卷扫描件为 ImageContent parts(每页过入模体积预算) */
async function buildPaperImages(taskId: string, files: GradingTask['papers'][number]['files']) {
  return loadPaperImageParts(taskId, files)
}

// ===== 编排(有状态) =====

/** 进行中的批改作业(per-task 中止句柄) */
const activeRuns = new Map<string, AbortController>()

function pushProgress(win: BrowserWindow | null, payload: GradingProgressPayload): void {
  sendToRenderer(win, IPC.IPC_GRADING_PROGRESS, payload)
}

/** 解析 provider 的 API key(keyless 本地 provider 给哨兵值);样卷识别等旁路复用 */
export function apiKeyFor(providerId: string): string | undefined {
  if (KEYLESS_PROVIDERS.has(providerId)) return 'local-no-key-needed'
  return keystoreService.getApiKey(providerId) ?? (getEnvApiKey(providerId) || undefined)
}

/** 单份试卷批改(一次视觉调用) */
async function gradePaperOnce(
  task: GradingTask,
  paperId: string,
  model: Model<Api>,
  apiKey: string,
  signal: AbortSignal,
): Promise<AiGradeResult> {
  const paper = task.papers.find((p) => p.id === paperId)
  if (!paper) throw new Error(`试卷不存在: ${paperId}`)
  const images = await buildPaperImages(task.id, paper.files)
  const messages: Message[] = [
    {
      role: 'user',
      content: [...images, { type: 'text', text: '请按量规批改这份试卷，只输出 JSON。' }],
      timestamp: Date.now(),
    },
  ]
  const assistant = await completeGradingCall(
    model,
    {
      systemPrompt: buildGradingPrompt(task.rubric, task.gradingMode ?? 'normal', task.kind),
      messages,
    },
    {
      apiKey,
      maxTokens: fastGradeMaxTokens(task.rubric.length, model.maxTokens),
      signal,
      // 同一任务量规不变: 打开短缓存,整班 50–60 份时后续请求应大量 cacheRead
      cacheRetention: 'short',
      sessionId: `grading:${task.id}`,
    },
  )
  if (assistant.stopReason === 'aborted') throw new Error('已中止')
  const { text, usage } = extractAssistantResult(assistant)
  const { questions, totalScore } = parseGradeResponse(text, task.rubric)
  return {
    questions,
    totalScore,
    model: { provider: model.provider, model: model.id },
    usage,
    finishedAt: new Date().toISOString(),
  }
}

/** 一份试卷按策略批改的产出: 双评档携带第二模型原始结果与分歧清单 */
export interface PaperGradeOutcome {
  result: AiGradeResult
  secondary?: AiGradeResult
  disputes?: string[]
}

/**
 * 四档批改策略路由(任务 gradingStrategy 字段):
 * fast=整卷一次调用(快改,不复验); standard=分阶段管线+同模型条件复验;
 * dual=两个视觉模型各跑分阶段管线,阈值内取均值/超阈值记分歧(教师仲裁);
 * extreme=极致 AI:纯视觉初评,两个子代理核验通过才给分,否则重裁+一个仲裁子代理。
 * 导出供集成测试(dual 共享 locate/页缓存的调用计数断言)。
 */
export async function gradePaperByStrategy(
  task: GradingTask,
  paperId: string,
  model: Model<Api>,
  model2: Model<Api> | undefined,
  apiKey: string,
  apiKey2: string | undefined,
  signal: AbortSignal,
  onStage?: (info: StagedStageInfo) => void,
): Promise<PaperGradeOutcome> {
  const strategy = normalizeGradingStrategy(task.gradingStrategy)
  if (strategy === 'fast') {
    return { result: await gradePaperOnce(task, paperId, model, apiKey, signal) }
  }
  if (strategy === 'extreme') {
    return { result: await gradePaperExtreme({ task, paperId, model, apiKey, signal, onStage }) }
  }
  if (strategy === 'dual') {
    if (!model2 || !apiKey2) {
      throw new Error('双评模式未配置第二模型(「模型」页的「批改作业模型」)')
    }
    // 双评共享一次 locate 与页缓存: 几何定位/读盘不是评分判断,共享不损
    // 双评独立性;两个模型各自的 grade/transcribe 调用照常独立计数。
    const shared: StagedSharedContext = {}
    const primary = await gradePaperStaged({
      task,
      paperId,
      model,
      apiKey,
      signal,
      selfVerify: false,
      onStage,
      shared,
    })
    const secondary = await gradePaperStaged({
      task,
      paperId,
      model: model2,
      apiKey: apiKey2,
      signal,
      selfVerify: false,
      onStage,
      shared,
    })
    const { merged, disputes } = mergeDualResults(primary, secondary, task.rubric)
    // 用量合并双模型(诚实计量)
    if (merged.usage && secondary.usage) {
      merged.usage.input += secondary.usage.input
      merged.usage.output += secondary.usage.output
      const cr = (merged.usage.cacheRead ?? 0) + (secondary.usage.cacheRead ?? 0)
      const cw = (merged.usage.cacheWrite ?? 0) + (secondary.usage.cacheWrite ?? 0)
      merged.usage.cacheRead = cr > 0 ? cr : undefined
      merged.usage.cacheWrite = cw > 0 ? cw : undefined
    }
    return { result: merged, secondary, disputes }
  }
  return {
    result: await gradePaperStaged({
      task,
      paperId,
      model,
      apiKey,
      signal,
      selfVerify: true,
      onStage,
    }),
  }
}

/** 开批前体检的输入: 所选档位会用到的模型与鉴权 */
export interface GradingSetupInput {
  ids: { providerId: string; modelId: string }
  model: Model<Api> | undefined
  apiKey: string | undefined
  strategy: GradingStrategy
  secondIds: { providerId: string; modelId: string } | null
  model2: Model<Api> | undefined
  apiKey2: string | undefined
}

/**
 * 开批前体检(纯函数): 把所选档位会用到的模型逐项检查,问题一次收齐。
 * 以前遇到第一个就抛 —— 教师改一处、再点一次才发现下一处。
 * 返回教师可读的问题清单,空数组表示可以开批。
 */
export function collectGradingSetupProblems(input: GradingSetupInput): string[] {
  const { ids, model, apiKey, strategy } = input
  // 只有双评档用第二模型;别的档位上传了第二模型的配置也不看
  const secondIds = strategy === 'dual' ? input.secondIds : null
  const problems: string[] = []
  if (!model) {
    problems.push(
      `批改模型不存在: ${ids.providerId}/${ids.modelId}(请在「模型」页的「批改作业模型」里配置)`,
    )
  } else if (!isVisionModel(model)) {
    problems.push(
      `模型 ${model.id} 不支持图像输入,请在「模型」页的「批改作业模型」里选一个支持图片的模型`,
    )
  }
  if (!apiKey) {
    problems.push(`Provider ${ids.providerId} 未配置 API Key`)
  }
  if (strategy === 'dual' && !secondIds) {
    problems.push('双评模式未配置第二模型(「模型」页的「批改作业模型」)')
  }
  if (secondIds) {
    const model2 = input.model2
    if (!model2) {
      problems.push(`双评第二模型不存在: ${secondIds.providerId}/${secondIds.modelId}`)
    } else if (!isVisionModel(model2)) {
      problems.push(`双评第二模型 ${model2.id} 不支持图像输入,请更换视觉模型`)
    }
    if (!input.apiKey2) {
      problems.push(`双评第二模型 Provider ${secondIds.providerId} 未配置 API Key`)
    }
  }
  return problems
}

/**
 * 批改前同步校验: 模型/视觉能力/API Key + 双评第二模型,问题一次报全。
 * startGrading 与 regradePapers 共用,避免两处校验漂移;失败直接抛,不改任务状态。
 */
function resolveGradingExecution(task: GradingTask) {
  const settings = settingsService.getSettings()
  const ids = resolveGradingModelIds(settings)
  const strategy = normalizeGradingStrategy(task.gradingStrategy)
  const secondIds = strategy === 'dual' ? resolveSecondaryGradingModelIds(settings) : null
  const setup: GradingSetupInput = {
    ids,
    model: resolveModel(ids.providerId, ids.modelId),
    apiKey: apiKeyFor(ids.providerId),
    strategy,
    secondIds,
    model2: secondIds ? resolveModel(secondIds.providerId, secondIds.modelId) : undefined,
    apiKey2: secondIds ? apiKeyFor(secondIds.providerId) : undefined,
  }
  const problems = collectGradingSetupProblems(setup)
  const { model, apiKey } = setup
  if (problems.length > 0 || !model || !apiKey) {
    throw new Error(problems.length > 0 ? problems.join('；') : '批改模型未就绪')
  }
  return {
    model,
    apiKey,
    strategy,
    secondIds,
    model2: setup.model2,
    apiKey2: setup.apiKey2,
  }
}

/**
 * 收尾时的一次纯文本调用(日常作业的讲评建议 / 考试卷的结果摘要): 读最新的任务交给 write,
 * 落库由 write 自己做。只是锦上添花的一步 —— 失败只记日志,不影响批改结果与任务状态。
 */
async function writeClosingNote(
  taskId: string,
  label: string,
  write: (latest: GradingTask) => Promise<void>,
): Promise<void> {
  try {
    const latest = await gradingService.getTask(taskId)
    await write(latest)
  } catch (err) {
    log('warn', 'grading', `${label} failed: ${taskId}: ${errText(err)}`)
  }
}

/** 日常作业批完写讲评建议: 按题统计 + 名单 → 一小段文字,落进 task.homeworkNotes */
function writeHomeworkNotes(
  taskId: string,
  rosterNames: string[],
  model: Model<Api>,
  apiKey: string,
  signal: AbortSignal,
): Promise<void> {
  return writeClosingNote(taskId, 'homework notes', async (latest) => {
    const notes = await generateHomeworkNotes(latest, rosterNames, model, apiKey, signal)
    if (notes.length > 0) await gradingService.saveHomeworkNotes(taskId, notes)
  })
}

/** 考试卷批完写结果摘要(三到五句),落进 task.completionSummary;分数变了(重改)就重写 */
function writeCompletionSummary(
  taskId: string,
  model: Model<Api>,
  apiKey: string,
  signal: AbortSignal,
): Promise<void> {
  return writeClosingNote(taskId, 'completion summary', async (latest) => {
    const summary = await generateExamSummary(latest, model, apiKey, signal)
    if (summary.length > 0) await gradingService.saveCompletionSummary(taskId, summary)
  })
}

/**
 * 启动整批 AI 批改(异步作业,立即返回):
 * ready|review → grading → (可选)卷面归组 → 逐份 pending/failed 试卷 → review。
 * 失败试卷记录 error,可再次 run(仅重试 failed/pending)。
 * 识别与批改都在作业内执行,invoke 只做同步校验;进度经 grading:progress,可 abort。
 * 日常作业没有量规时,归组之后先「AI 拟定作业标准」(失败则回到就绪),再逐份批改。
 */
export async function startGrading(
  taskId: string,
  win: BrowserWindow | null,
  roster: StudentCandidate[] = [],
  opts?: { autoPublish?: boolean },
): Promise<void> {
  // batch176: 统一运行槽(批改/重改/识别归属互斥)。检查与占位是同一条同步
  // 语句,不会留"检查通过但未占位"的窗口;冲突文案由 run-guard 按在跑作业给。
  acquireTaskRun(taskId, 'grading')
  // batch174: 检查与占位必须是同步原子区 —— 原实现把 activeRuns.set 放在
  // await getTask / setStatus 之后,两次并发 start(双击"开始批改"、渲染层重试
  // 与自动触发同时到达)都能通过检查,同一任务跑起两条管线:每份卷 AI 批两遍
  // (费用翻倍)、进度乱跳、saveAiResult/终态/自动发布交替覆盖。
  // 占位后任何一步校验失败都要退回(否则教师修好量规后永远"已在批改中")。
  const controller = new AbortController()
  activeRuns.set(taskId, controller)
  let task: Awaited<ReturnType<typeof gradingService.getTask>>
  let pendingNow: typeof task.papers
  let unassigned: typeof task.papers
  let willIdentify = false
  let model: ReturnType<typeof resolveGradingExecution>['model']
  let apiKey: string | undefined
  let strategy: ReturnType<typeof resolveGradingExecution>['strategy']
  let secondIds: ReturnType<typeof resolveGradingExecution>['secondIds']
  let model2: ReturnType<typeof resolveGradingExecution>['model2']
  let apiKey2: string | undefined
  /** 日常作业: 不自动发布成绩,批完写一段讲评建议 */
  let homework = false
  /** 日常作业且没有量规: 批改作业里先由 AI 从学生作业拟定评分标准 */
  let needsDraft = false
  try {
    task = await gradingService.getTask(taskId)
    if (task.status !== 'ready' && task.status !== 'review') {
      throw new Error(`任务状态 ${task.status} 不能开始批改(需先标记就绪)`)
    }
    homework = isHomeworkTask(task)
    needsDraft = homework && task.rubric.length === 0
    if (task.rubric.length === 0 && !homework) {
      throw new Error('量规为空,请先录入题目与评分标准')
    }
    unassigned = task.papers.filter((p) => p.studentName === null)
    pendingNow = task.papers.filter(
      (p) => p.studentName !== null && (p.status === 'pending' || p.status === 'failed'),
    )
    willIdentify = unassigned.length > 0 && roster.length > 0
    if (pendingNow.length === 0 && !willIdentify) {
      throw new Error('没有待批改的试卷(请先归组,或保证卷面姓名在班级名单中能唯一对上)')
    }
    // 模型与鉴权(同步失败直接抛给调用方,任务不进入 grading 态)
    ;({ model, apiKey, strategy, secondIds, model2, apiKey2 } = resolveGradingExecution(task))

    await gradingService.setStatus(taskId, 'grading')
  } catch (err) {
    if (activeRuns.get(taskId) === controller) activeRuns.delete(taskId)
    releaseTaskRun(taskId, 'grading')
    throw err
  }
  log(
    'info',
    'grading',
    `grading started: ${taskId} (pending=${pendingNow.length} identify=${willIdentify ? unassigned.length : 0}, ${model.provider}/${model.id}, strategy=${strategy}${secondIds ? ` + ${secondIds.providerId}/${secondIds.modelId}` : ''})`,
  )

  // 异步作业: 不 await,完成/失败经进度事件与任务状态体现
  void (async () => {
    let gradedCount = 0
    let failedCount = 0
    let aborted = false
    let cacheRead = 0
    let cacheWrite = 0
    let inputTokens = 0
    let targets = pendingNow
    // 「AI 拟定作业标准」失败的原因: 没有标准就不批,收尾时任务回到就绪
    let prepareError: string | undefined
    // 批完汇报用: 这一次是不是被「需要教师处理的卷」拦下没发布(ADR 0021);
    // 有没有发布由收尾后的任务状态推(发布成功即 published 态), 不另存标志
    let heldBack = false
    try {
      if (willIdentify) {
        const { identifyUnassignedPapers } = await import('./identify-papers')
        try {
          await identifyUnassignedPapers(taskId, roster, {
            signal: controller.signal,
            allowWhileGrading: true,
            onProgress: (p) => {
              pushProgress(win, {
                taskId,
                phase: 'identify',
                paperId: p.paperId,
                index: p.index,
                total: p.total,
              })
            },
          })
        } catch (err) {
          log('warn', 'grading', `identify failed: ${taskId}: ${errText(err)}`)
        }
        if (controller.signal.aborted) {
          aborted = true
        } else {
          const latest = await gradingService.getTask(taskId)
          targets = latest.papers.filter(
            (p) => p.studentName !== null && (p.status === 'pending' || p.status === 'failed'),
          )
        }
      }

      if (!aborted && needsDraft) {
        pushProgress(win, {
          taskId,
          phase: 'stage',
          stage: 'AI 正在拟定作业标准',
          stageIndex: 0,
          stageTotal: 0,
          total: targets.length,
        })
        try {
          const latest = await gradingService.getTask(taskId)
          const rubric = await draftHomeworkRubric(latest, model, apiKey, controller.signal)
          await gradingService.saveAiDraftedRubric(taskId, rubric)
        } catch (err) {
          if (controller.signal.aborted) {
            aborted = true
          } else {
            prepareError = errText(err)
            log('warn', 'grading', `homework rubric draft failed: ${taskId}: ${prepareError}`)
            targets = []
            pushProgress(win, { taskId, phase: 'failed', prepare: true, error: prepareError })
          }
        }
      }

      if (!aborted) {
        const taskForGrade = await gradingService.getTask(taskId)
        for (const [i, paper] of targets.entries()) {
          if (controller.signal.aborted) {
            aborted = true
            break
          }
          pushProgress(win, {
            taskId,
            phase: 'start',
            paperId: paper.id,
            studentName: paper.studentName ?? undefined,
            index: i + 1,
            total: targets.length,
          })
          try {
            const onStage = (info: StagedStageInfo) =>
              pushProgress(win, {
                taskId,
                phase: 'stage',
                paperId: paper.id,
                studentName: paper.studentName ?? undefined,
                index: i + 1,
                total: targets.length,
                stage: info.label,
                stageIndex: info.index,
                stageTotal: info.total,
              })
            const outcome = await gradePaperByStrategy(
              taskForGrade,
              paper.id,
              model,
              model2,
              apiKey,
              apiKey2,
              controller.signal,
              onStage,
            )
            const result = outcome.result
            await gradingService.saveAiResult(
              taskId,
              paper.id,
              result,
              outcome.secondary || (outcome.disputes?.length ?? 0) > 0
                ? { aiSecondary: outcome.secondary, disputedQuestions: outcome.disputes }
                : undefined,
            )
            if ((outcome.disputes?.length ?? 0) > 0) {
              log(
                'info',
                'grading',
                `dual disputes: ${taskId}/${paper.id}: ${outcome.disputes?.join(',')}`,
              )
            }
            gradedCount++
            inputTokens += result.usage?.input ?? 0
            cacheRead += result.usage?.cacheRead ?? 0
            cacheWrite += result.usage?.cacheWrite ?? 0
            pushProgress(win, {
              taskId,
              phase: 'graded',
              paperId: paper.id,
              studentName: paper.studentName ?? undefined,
              index: i + 1,
              total: targets.length,
              score: result.totalScore,
            })
          } catch (err) {
            if (controller.signal.aborted) {
              aborted = true
              break
            }
            failedCount++
            const message = errText(err)
            await gradingService.savePaperError(taskId, paper.id, message)
            log('warn', 'grading', `paper failed: ${taskId}/${paper.id}: ${message}`)
            pushProgress(win, {
              taskId,
              phase: 'failed',
              paperId: paper.id,
              studentName: paper.studentName ?? undefined,
              index: i + 1,
              total: targets.length,
              error: message,
            })
          }
        }
      }

      // 日常作业: 批完写一段讲评建议(一次纯文本调用);写不出来不影响批改结果
      if (!aborted && !prepareError && homework && gradedCount > 0) {
        await writeHomeworkNotes(
          taskId,
          roster.map((s) => s.name),
          model,
          apiKey,
          controller.signal,
        )
      }
      // 考试卷: 批完写一段结果摘要(一次纯文本调用,只喂统计);写不出来不影响批改结果、发布与汇报
      if (!aborted && !prepareError && !homework && gradedCount > 0) {
        await writeCompletionSummary(taskId, model, apiKey, controller.signal)
      }
    } finally {
      // batch174: 只清自己那份占位,不误删后续运行的 controller
      if (activeRuns.get(taskId) === controller) activeRuns.delete(taskId)
      // batch176: 运行槽同样只释放自己的(所有权在 run-guard 内判断)
      releaseTaskRun(taskId, 'grading')
      // 终态: 中止且无任何成功 → 回 ready; 识别后仍无试卷 → 回 ready; 否则进 review 复核
      try {
        if (
          (aborted && gradedCount === 0) ||
          (gradedCount === 0 && failedCount === 0 && targets.length === 0)
        ) {
          await gradingService.setStatus(taskId, 'ready')
        } else {
          await gradingService.setStatus(taskId, 'review')
          // 日常作业不发布成绩(publishTask 也会拦,这里直接不去调)
          if (opts?.autoPublish && gradedCount > 0 && !aborted && !homework) {
            // 有需要教师处理的卷(认不出 / 批改失败 / 把握低的题 / 双评分歧)就不发布:
            // 任务停在待复核,批完汇报里说清楚;都没有才照旧发布(ADR 0021)
            const attention = collectGradingAttention(await gradingService.getTask(taskId))
            if (attention.total > 0) {
              heldBack = true
              log(
                'info',
                'grading',
                `auto-publish held back: ${taskId} (total=${attention.total} unrecognized=${attention.unrecognized.length} failed=${attention.failed} low=${attention.lowConfidence} disputed=${attention.disputed})`,
              )
            } else {
              try {
                const publishedResult = await gradingService.publishTask(taskId)
                invalidateOnExamsWrite()
                invalidateOnGradesWrite(
                  publishedResult.task.papers
                    .map((p) => p.studentName ?? '')
                    .filter((n) => n.length > 0),
                )
                log(
                  'info',
                  'grading',
                  `auto-published: ${taskId} (published=${publishedResult.published} skipped=${publishedResult.skipped.length})`,
                )
              } catch (err) {
                log('warn', 'grading', `auto-publish failed: ${taskId}: ${errText(err)}`)
              }
            }
          }
        }
      } catch (err) {
        log('error', 'grading', `setStatus after grading failed: ${errText(err)}`)
      }
      pushProgress(win, {
        taskId,
        phase: 'done',
        total: targets.length,
        gradedCount,
        failedCount,
        aborted,
        // 拟定失败的原因随收尾事件一起给: 界面在收尾后只显示这一条
        ...(prepareError !== undefined ? { error: prepareError, prepare: true } : {}),
      })
      log(
        'info',
        'grading',
        `grading finished: ${taskId} (graded=${gradedCount} failed=${failedCount} aborted=${aborted} input=${inputTokens} cacheRead=${cacheRead} cacheWrite=${cacheWrite})`,
      )
      // 批完汇报: 任务状态已定、发布与否已决,页面(通知中心 / 汇报卡)与桌面通知拿的是同一份
      try {
        const latest = await gradingService.getTask(taskId)
        emitGradingCompleted(
          win,
          buildCompletedEvent({
            task: latest,
            gradedCount,
            failedCount,
            aborted,
            heldBack,
            // 没能开始批改时才带原因
            ...(prepareError !== undefined ? { error: prepareError } : {}),
          }),
        )
      } catch (err) {
        log('warn', 'grading', `completion report failed: ${taskId}: ${errText(err)}`)
      }
    }
  })()
}

/** 中止指定任务的批改作业(进行中的那一份请求被 abort,已完成的结果保留) */
export function abortGrading(taskId: string): boolean {
  const controller = activeRuns.get(taskId)
  if (!controller) return false
  controller.abort()
  return true
}

/** 任务是否正在批改 */
export function isGradingActive(taskId: string): boolean {
  return activeRuns.has(taskId)
}

/**
 * 重改: 对指定试卷重新跑一次 AI 批改(覆盖上次结果与复核)。
 * 异步作业,与 startGrading 共用 activeRuns/进度通道/中止;结束回 review 态
 * (published 任务重改后需重新发布才进学业分析)。
 */
export async function regradePapers(
  taskId: string,
  paperIds: string[],
  win: BrowserWindow | null,
): Promise<void> {
  // batch176: 统一运行槽(与识别归属互斥),见 run-guard
  acquireTaskRun(taskId, 'regrade')
  // batch175: 与 startGrading 同一竞态修正 —— 检查与占位必须同步原子区。
  // 原实现 activeRuns.set 在 await(getTask)/重置/ setStatus 之后,双击"重改"
  // 或"重改与批量批改同时到达"时两条作业并行:每卷 AI 批两遍、进度乱跳,
  // 更糟的是第二份快照可能拍到第一份已重置后的空 ai,回滚时把旧分抹掉。
  // 另外"重置旧结果 → setStatus"整段失败都要回滚已重置的卷(原实现只回滚
  // reset 循环内的失败,setStatus 抛错时旧分与教师复核已被清空且不恢复)。
  const controller = new AbortController()
  activeRuns.set(taskId, controller)

  // 重置前快照旧结果: 重改失败/中止时回滚,不因一次模型抽风丢掉旧分数与复核
  const snapshots = new Map<
    string,
    {
      ai: GradingPaper['ai']
      aiSecondary: GradingPaper['aiSecondary']
      disputedQuestions: GradingPaper['disputedQuestions']
      review: GradingPaper['review']
      error?: string
      status: GradingPaper['status']
    }
  >()
  const resetDone: string[] = []
  let ids: string[] = []
  let model: ReturnType<typeof resolveGradingExecution>['model']
  let apiKey: string | undefined
  let model2: ReturnType<typeof resolveGradingExecution>['model2']
  let apiKey2: string | undefined
  /** 日常作业: 重改结束后重写讲评建议 */
  let homework = false
  try {
    ids = [...new Set(paperIds)].filter((id) => typeof id === 'string' && id.length > 0)
    if (ids.length === 0) throw new Error('没有要重改的试卷')
    const task = await gradingService.getTask(taskId)
    if (task.status === 'grading') throw new Error('任务正在批改中,不能重改')
    homework = isHomeworkTask(task)
    if (task.rubric.length === 0)
      throw new Error('量规为空,无法重改')

      // 模型与鉴权(同步失败直接抛,不改任务状态)
    ;({ model, apiKey, model2, apiKey2 } = resolveGradingExecution(task))

    for (const paperId of ids) {
      const paper = task.papers.find((p) => p.id === paperId)
      if (!paper) throw new Error(`试卷不存在: ${paperId}`)
      snapshots.set(paperId, {
        ai: paper.ai,
        aiSecondary: paper.aiSecondary,
        disputedQuestions: paper.disputedQuestions,
        review: paper.review,
        error: paper.error,
        status: paper.status,
      })
    }
    // 重置在状态迁移前逐份完成(无扫描件等校验失败直接抛,不进作业)
    // batch64: 中途失败回滚已重置卷 — resetPaperForRegrade 清空 ai/review
    // 并落盘,第二份抛错时第一份旧分与教师复核已永久清空;快照已建,
    // 此路径须用之(逐份恢复,回滚失败仅记日志不掩盖原始错误)。
    for (const paperId of ids) {
      await gradingService.resetPaperForRegrade(taskId, paperId)
      resetDone.push(paperId)
    }
    await gradingService.setStatus(taskId, 'grading')
  } catch (err) {
    for (const paperId of resetDone) {
      const snap = snapshots.get(paperId)
      if (!snap) continue
      try {
        await gradingService.applyPaperSnapshot(taskId, paperId, snap)
      } catch (rollbackErr) {
        log(
          'error',
          'grading',
          `regrade reset rollback failed: ${taskId}/${paperId}: ${errText(rollbackErr)}`,
        )
      }
    }
    if (activeRuns.get(taskId) === controller) activeRuns.delete(taskId)
    releaseTaskRun(taskId, 'regrade')
    throw err
  }
  log('info', 'grading', `regrade started: ${taskId} (papers=${ids.length})`)

  /** 回滚一份卷: 保留旧 ai/复核;本轮有新错误则标 failed 留错误信息,否则恢复原状态 */
  const rollbackPaper = async (paperId: string, newError?: string) => {
    const snap = snapshots.get(paperId)
    if (!snap) return
    try {
      await gradingService.applyPaperSnapshot(taskId, paperId, {
        ai: snap.ai,
        aiSecondary: snap.aiSecondary,
        disputedQuestions: snap.disputedQuestions,
        review: snap.review,
        error: newError ?? snap.error,
        status: newError ? 'failed' : snap.status,
      })
    } catch (err) {
      log('error', 'grading', `regrade rollback failed: ${taskId}/${paperId}: ${errText(err)}`)
    }
  }

  void (async () => {
    let gradedCount = 0
    let failedCount = 0
    let aborted = false
    try {
      const taskForGrade = await gradingService.getTask(taskId)
      for (const [i, paperId] of ids.entries()) {
        if (controller.signal.aborted) {
          aborted = true
          break
        }
        const paper = taskForGrade.papers.find((p) => p.id === paperId)
        pushProgress(win, {
          taskId,
          phase: 'start',
          paperId,
          studentName: paper?.studentName ?? undefined,
          index: i + 1,
          total: ids.length,
        })
        try {
          // 重试一次: 小模型偶发空输出/瞬时传输失败(实测 0.5s 级),重试通常即过;
          // 解析类错误(isGradingParseError)不再整体重试,直接上抛标 failed
          const onStage = (info: StagedStageInfo) =>
            pushProgress(win, {
              taskId,
              phase: 'stage',
              paperId,
              studentName: paper?.studentName ?? undefined,
              index: i + 1,
              total: ids.length,
              stage: info.label,
              stageIndex: info.index,
              stageTotal: info.total,
            })
          let outcome: PaperGradeOutcome | null = null
          let lastErr: unknown = null
          for (let attempt = 0; attempt < 2 && !controller.signal.aborted; attempt++) {
            try {
              outcome = await gradePaperByStrategy(
                taskForGrade,
                paperId,
                model,
                model2,
                apiKey,
                apiKey2,
                controller.signal,
                onStage,
              )
              break
            } catch (err) {
              lastErr = err
              if (controller.signal.aborted) throw err
              // 解析类错误重试大概率原样复现,不消耗第二次整卷调用
              // (与 staged-pipeline withRetry 同一分类器双路收敛)
              if (isGradingParseError(err)) throw err
            }
          }
          if (!outcome) throw lastErr ?? new Error('批改未产出结果')
          const result = outcome.result
          await gradingService.saveAiResult(
            taskId,
            paperId,
            result,
            outcome.secondary || (outcome.disputes?.length ?? 0) > 0
              ? { aiSecondary: outcome.secondary, disputedQuestions: outcome.disputes }
              : undefined,
          )
          gradedCount++
          pushProgress(win, {
            taskId,
            phase: 'graded',
            paperId,
            studentName: paper?.studentName ?? undefined,
            index: i + 1,
            total: ids.length,
            score: result.totalScore,
          })
        } catch (err) {
          if (controller.signal.aborted) {
            aborted = true
            break
          }
          failedCount++
          const message = errText(err)
          await rollbackPaper(paperId, message)
          log('warn', 'grading', `regrade paper failed: ${taskId}/${paperId}: ${message}`)
          pushProgress(win, {
            taskId,
            phase: 'failed',
            paperId,
            studentName: paper?.studentName ?? undefined,
            index: i + 1,
            total: ids.length,
            error: message,
          })
        }
      }
      // 日常作业: 分数变了讲评建议也要跟着变(失败只记日志;这里没有名单,不报未交)
      if (!aborted && homework && gradedCount > 0) {
        await writeHomeworkNotes(taskId, [], model, apiKey, controller.signal)
      }
      // 考试卷: 分数变了结果摘要也要跟着变
      if (!aborted && !homework && gradedCount > 0) {
        await writeCompletionSummary(taskId, model, apiKey, controller.signal)
      }
      if (aborted) {
        // 未轮到的卷恢复重改前原状
        for (const paperId of ids.slice(gradedCount + failedCount)) {
          await rollbackPaper(paperId)
        }
      }
    } finally {
      // batch174: 只清自己那份占位,不误删后续运行的 controller
      if (activeRuns.get(taskId) === controller) activeRuns.delete(taskId)
      // batch176: 运行槽只释放自己的
      releaseTaskRun(taskId, 'regrade')
      try {
        // 回 review(中止/失败也如此): 回滚的卷保留旧结果可复核,已发布的重新发布
        await gradingService.setStatus(taskId, 'review')
      } catch (err) {
        log('error', 'grading', `setStatus after regrade failed: ${taskId}: ${errText(err)}`)
      }
      pushProgress(win, {
        taskId,
        phase: 'done',
        total: ids.length,
        gradedCount,
        failedCount,
        aborted,
      })
      log(
        'info',
        'grading',
        `regrade finished: ${taskId} (graded=${gradedCount} failed=${failedCount} aborted=${aborted})`,
      )
    }
  })()
}
