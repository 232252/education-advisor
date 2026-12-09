// =============================================================
// grading/completion — 批完汇报
//
// 把批改交给 AI 之后, 教师不在页面上也要知道「批完了、有没有需要处理的卷」。
// 汇报 = 一条 grading:completed 事件(页面: 通知中心 / 汇报卡) + 一条桌面通知(窗口不在前台时)。
//
// 口径:
//   - 载荷从「收尾后的任务 + 这一轮的计数」拼: 状态、发布与否都已定下;
//   - 标题与「需要你处理」清单按数据拼, 不等模型; 一段话没写出来就不带;
//   - 一段话: 日常作业是讲评建议(ADR 0020 已有的那次调用), 考试卷是收尾多出的
//     一次纯文本调用 —— 只喂统计数字, 不送图、不含学生姓名, 落 task.completionSummary;
//   - 需要教师处理的卷只看 collectGradingAttention 一处判据。
// 本模块不碰任务存储: 读写由 grading-pipeline 调 gradingService 完成。
// =============================================================

import type { Api, Message, Model } from '@main/services/llm-contracts'
import {
  collectGradingAttention,
  effectiveQuestionScore,
  effectiveTotalScoreForRubric,
  isHomeworkTask,
  normalizeGradingKind,
  rubricFullMark,
} from '@shared/grading-helpers'
import * as IPC from '@shared/ipc-channels'
import type { GradingCompletedEvent, GradingTask } from '@shared/types'
import type { BrowserWindow } from 'electron'
import { sendToRenderer } from '../../ipc/broadcast'
import { errText } from '../../utils/err-text'
import { log } from '../../utils/logger'
import { isAnyWindowFocused, revealWindow, showDesktopNotification } from '../desktop-notify'
import { completeGradingCall } from './llm-call'
import { cleanModelProse, extractAssistantText } from './llm-message'

/** 结果摘要最长字数 */
export const COMPLETION_SUMMARY_MAX_CHARS = 600
const SUMMARY_MAX_TOKENS = 1024
/** 桌面通知正文(结果摘要)最多带到多少字 */
const TOAST_BODY_MAX_CHARS = 120

// ===== 结果摘要所依据的统计 =====

/** 一道题的班级情况 */
export interface ExamSummaryQuestion {
  title: string
  fullMark: number
  /** 读得出这道题分数的份数 */
  graded: number
  /** 平均得分(一份都读不出时不带) */
  average?: number
  /** 没得满分的份数 */
  notFull: number
}

/** 结果摘要给模型看的统计: 只有数字, 没有学生姓名 */
export interface ExamSummaryFacts {
  /** 进整体统计的份数(量规里每道题都读得出分数的卷) */
  graded: number
  failed: number
  unrecognized: number
  lowConfidence: number
  disputed: number
  /** 试卷满分(量规满分之和) */
  fullMarks: number
  average?: number
  highest?: number
  lowest?: number
  questions: ExamSummaryQuestion[]
}

const round1 = (n: number) => Math.round(n * 10) / 10

/**
 * 从批改结果算统计。整体平均只算「量规里每道题都有生效分」的卷(与发布的门槛同口径),
 * 逐题情况按读得出该题分数的卷算; 生效分 = 教师覆盖优先。容器守卫: 损坏 JSON 不得抛。
 */
export function buildExamSummaryFacts(task: GradingTask): ExamSummaryFacts {
  const attention = collectGradingAttention(task)
  const rubric = (Array.isArray(task?.rubric) ? task.rubric : []).filter(
    (q) => q && typeof q === 'object',
  )
  const papers = (Array.isArray(task?.papers) ? task.papers : []).filter(
    (p) => p && typeof p === 'object',
  )
  const questions = new Map<string, { stat: ExamSummaryQuestion; sum: number }>()
  for (const q of rubric) {
    // 同 id 的题在量规里出现两次时 Map 只留一个(与作业汇总同口径)
    if (questions.has(q.id)) continue
    questions.set(q.id, {
      stat: {
        title: q.title,
        fullMark: Number.isFinite(q.fullMark) ? q.fullMark : 0,
        graded: 0,
        notFull: 0,
      },
      sum: 0,
    })
  }

  let graded = 0
  let sum = 0
  let highest = Number.NEGATIVE_INFINITY
  let lowest = Number.POSITIVE_INFINITY
  for (const paper of papers) {
    for (const q of rubric) {
      const score = effectiveQuestionScore(paper, q.id)
      if (score === null) continue
      const entry = questions.get(q.id)
      if (!entry) continue
      entry.stat.graded++
      entry.sum += score
      if (score < entry.stat.fullMark) entry.stat.notFull++
    }
    const total = effectiveTotalScoreForRubric(paper, rubric)
    if (total === null) continue
    graded++
    sum += total
    highest = Math.max(highest, total)
    lowest = Math.min(lowest, total)
  }

  return {
    graded,
    failed: attention.failed,
    unrecognized: attention.unrecognized.length,
    lowConfidence: attention.lowConfidence,
    disputed: attention.disputed,
    fullMarks: rubricFullMark(rubric),
    ...(graded > 0 ? { average: round1(sum / graded), highest, lowest } : {}),
    questions: [...questions.values()].map(({ stat, sum: qSum }) => ({
      ...stat,
      ...(stat.graded > 0 ? { average: round1(qSum / stat.graded) } : {}),
    })),
  }
}

/** 构造结果摘要的 system prompt: 只给统计, 不给图、不给姓名 */
export function buildExamSummaryPrompt(facts: ExamSummaryFacts): string {
  const handling = [
    facts.unrecognized > 0 ? `${facts.unrecognized} 份没认出是谁的` : '',
    facts.failed > 0 ? `${facts.failed} 份批改失败` : '',
    facts.lowConfidence > 0 ? `${facts.lowConfidence} 份有把握低的题` : '',
    facts.disputed > 0 ? `${facts.disputed} 份双评分歧` : '',
  ].filter((s) => s.length > 0)
  return [
    '你是这位老师的助教。下面是一次考试或测验的批改结果统计，请写一段给老师看的批完汇报：先用一句话说整体（多少份、平均分怎么样），再点出最值得讲评的一两道题，最后提醒还有哪些卷需要老师处理。面向老师、口语一点，不要套话，三到五句、200 字以内，不要标题、不要列表、不要 markdown，不要编造统计里没有的数字。',
    '',
    `已批 ${facts.graded} 份(满分 ${facts.fullMarks} 分)${
      facts.average !== undefined
        ? `, 平均 ${facts.average} 分, 最高 ${facts.highest} 分, 最低 ${facts.lowest} 分`
        : ''
    }。`,
    ...(handling.length > 0 ? [`需要老师处理: ${handling.join('、')}。`] : []),
    ...(facts.questions.length > 0
      ? [
          '按题情况(平均得分 / 没得满分的人数):',
          ...facts.questions.map(
            (q, i) =>
              `${i + 1}. ${q.title}: 满分 ${q.fullMark} 分${q.average !== undefined ? `, 平均 ${q.average} 分` : ''}, ${q.notFull} 人没得满分`,
          ),
        ]
      : []),
  ].join('\n')
}

/** 结果摘要落库前的清洗: 整段围栏剥掉、去首尾空白、过长截断;空输出给空串 */
export function cleanCompletionSummary(text: string): string {
  return cleanModelProse(text, COMPLETION_SUMMARY_MAX_CHARS)
}

/**
 * 生成考试卷的结果摘要(一次纯文本调用): 只喂统计数字, 不送图。
 * 返回空串表示模型没写出东西(调用方据此不落库);调用失败原样抛给调用方。
 */
export async function generateExamSummary(
  task: GradingTask,
  model: Model<Api>,
  apiKey: string,
  signal?: AbortSignal,
): Promise<string> {
  const messages: Message[] = [
    { role: 'user', content: [{ type: 'text', text: '请写批完汇报。' }], timestamp: Date.now() },
  ]
  const assistant = await completeGradingCall(
    model,
    { systemPrompt: buildExamSummaryPrompt(buildExamSummaryFacts(task)), messages },
    {
      apiKey,
      maxTokens: Math.min(SUMMARY_MAX_TOKENS, model.maxTokens || SUMMARY_MAX_TOKENS),
      signal,
    },
  )
  if (assistant.stopReason === 'aborted') throw new Error('已中止')
  return cleanCompletionSummary(extractAssistantText(assistant))
}

// ===== 汇报载荷与标题 =====

/** 拼汇报载荷所需的输入: 收尾后的任务 + 这一轮的计数 */
export interface CompletedRunInput {
  task: GradingTask
  gradedCount: number
  failedCount: number
  aborted: boolean
  /** 想自动发布但有需要教师处理的卷, 拦下了 */
  heldBack: boolean
  error?: string
}

/** 拼汇报载荷: 状态取收尾后的任务, 一段话日常作业取讲评建议、考试卷取结果摘要 */
export function buildCompletedEvent(input: CompletedRunInput): GradingCompletedEvent {
  const task = input.task
  const prose = isHomeworkTask(task) ? task.homeworkNotes : task.completionSummary
  return {
    taskId: task.id,
    taskName: task.name,
    kind: normalizeGradingKind(task.kind),
    status: task.status,
    gradedCount: input.gradedCount,
    failedCount: input.failedCount,
    aborted: input.aborted,
    // 发布成功即 published 态; 一轮批改只能从就绪/待复核开始, 所以状态就能说明这一轮发没发布
    published: task.status === 'published',
    heldBack: input.heldBack,
    attention: collectGradingAttention(task),
    ...(prose && prose.trim().length > 0 ? { summary: prose } : {}),
    ...(input.error !== undefined ? { error: input.error } : {}),
  }
}

/** 「需要你处理」清单的一句话: 四类按固定顺序, 没有的那类不出现 */
export function describeAttention(attention: GradingCompletedEvent['attention']): string {
  return [
    attention.unrecognized.length > 0 ? `${attention.unrecognized.length} 份没认出` : '',
    attention.failed > 0 ? `${attention.failed} 份批改失败` : '',
    attention.lowConfidence > 0 ? `${attention.lowConfidence} 份有把握低的题` : '',
    attention.disputed > 0 ? `${attention.disputed} 份双评分歧` : '',
  ]
    .filter((s) => s.length > 0)
    .join('、')
}

/** 收尾之后那句「接下来怎样」: 发布了 / 被拦下没发布 / 等你复核; 日常作业不提发布 */
function completionTail(event: GradingCompletedEvent): string {
  if (event.published) return ',成绩已发布'
  if (event.kind !== 'exam') return ''
  return event.heldBack ? ',先不发布' : ',等你复核'
}

/** 桌面通知的标题: 按数据拼, 不等模型 */
export function buildCompletionHeadline(event: GradingCompletedEvent): string {
  const name = `「${event.taskName}」`
  if (event.error !== undefined) return `${name}没能开始批改:${event.error}`
  if (event.aborted) return `${name}的批改已中止:已批 ${event.gradedCount} 份`
  if (event.gradedCount === 0) {
    return `${name}没有批出结果:${
      event.failedCount > 0 ? `${event.failedCount} 份批改失败` : '没有可批的试卷'
    }`
  }
  if (event.attention.total > 0) {
    return `${name}批完了:已批 ${event.gradedCount} 份,${event.attention.total} 份需要你看(${describeAttention(event.attention)})${completionTail(event)}`
  }
  return `${name}批完了:${event.gradedCount} 份全部批好${completionTail(event)}`
}

// ===== 下发 =====

/**
 * 发批完汇报: 先发事件给页面(通知中心与汇报卡), 窗口不在前台再弹桌面通知 ——
 * 教师正盯着页面时不打扰。两步各自兜错: 汇报发不出去不能让批改作业留下未处理的拒绝。
 */
export function emitGradingCompleted(
  win: BrowserWindow | null | undefined,
  event: GradingCompletedEvent,
): void {
  try {
    sendToRenderer(win, IPC.IPC_GRADING_COMPLETED, event)
  } catch (err) {
    log('warn', 'grading', `completion event failed: ${event.taskId}: ${errText(err)}`)
  }
  try {
    if (!isAnyWindowFocused()) {
      showDesktopNotification({
        title: buildCompletionHeadline(event),
        body: event.summary?.slice(0, TOAST_BODY_MAX_CHARS),
        onClick: () => revealWindow(win),
      })
    }
  } catch (err) {
    log('warn', 'grading', `completion notification failed: ${event.taskId}: ${errText(err)}`)
  }
}
