// =============================================================
// grading/homework — 日常作业: AI 拟定评分标准 + 讲评建议
//
// 背景: 日常作业(课本第几页、练习册几道题)通常没有量规,而批改管线的一切
// 都围着量规转 —— 教师得先自己把题目和评分标准录一遍,日常作业根本用不起来。
// 这里补上「AI 拟定标准」: 开批时若任务没有量规,取几份学生作业(加教师写的
// 作业要求)让模型列出题目与判定要点,落成量规后再走原有的四档批改。
//
// 口径:
//   - 拟定标准 = 一次视觉调用: 最多 3 份学生作业、合计最多 8 页,首份尽量给全
//     (整份看全才知道作业一共有几道题),剩余名额再给别的学生对照;
//   - 解析走与样卷识别同一条容错阶梯(llm-json);题目数上限 40,一条都没有算失败;
//   - 拟定出来的标准标上 rubricDraftedByAi,教师核对后可改(改完「换标准重批」);
//   - 讲评建议 = 一次纯文本调用: 只喂按题统计与名单(shared/homework-summary),
//     不再送图;空输出不落库。
// 本模块不碰任务存储: 读写由 grading-pipeline 调 gradingService 完成。
// =============================================================

import type { Api, Message, Model } from '@main/services/llm-contracts'
import { buildHomeworkStats, type HomeworkStats } from '@shared/homework-summary'
import type { GradingPaper, GradingTask, PaperFile, RubricQuestion } from '@shared/types'
import { log } from '../../utils/logger'
import { loadPaperImageParts, type ModelImagePart } from './image-budget'
import { completeGradingCall } from './llm-call'
import { extractFirstCodeFence, parseLlmJson } from './llm-json'
import { extractAssistantText } from './llm-message'

/** 拟定标准时最多看几份学生的作业 */
export const HOMEWORK_RUBRIC_SAMPLE_PAPERS = 3
/** 拟定标准时合计最多看几页(防词耗爆炸;首份尽量给全) */
export const HOMEWORK_RUBRIC_SAMPLE_PAGES = 8
/** 量规题目数上限(逐题输出会被截断;超出的部分丢弃) */
export const HOMEWORK_RUBRIC_MAX_QUESTIONS = 40
/** 讲评建议最长字数(详情页卡片与 CSV 里的一小段) */
export const HOMEWORK_NOTES_MAX_CHARS = 600
/** 拟定标准: 题目 + 判定要点,输出比单份批改长 */
const DRAFT_MAX_TOKENS = 8192
/** 讲评建议: 200 字上下的短文 */
const NOTES_MAX_TOKENS = 1024
/** 平时作业通常不计分: 没有标注分值时每小题的默认满分 */
const DEFAULT_QUESTION_MARK = 10

// ===== 拟定评分标准(纯函数) =====

/** 构造「从学生作业拟定评分标准」的 system prompt; brief 是教师写的作业要求(可没有) */
export function buildHomeworkRubricPrompt(brief?: string): string {
  const briefText = brief?.trim() ?? ''
  return [
    '你是经验丰富的教师。给你几份学生交上来的日常作业（照片或扫描页），请弄清这份作业有哪些题、每题怎样算做对，拟定一份评分标准。只输出 JSON，不要解释或多余文字。',
    '',
    '怎样拆题:',
    '- 每道小题单独一条（按卷面题号，如「第 3 题」「第 7 题(2)」）；同一大题的各小题分别列出，不要合并成一条',
    '- 题名照卷面题号写，简短；需要时带上半句题干',
    `- 题目总数不超过 ${HOMEWORK_RUBRIC_MAX_QUESTIONS} 条；题目更多时把同一大题里的小题按大题合并，仍不超过这个数`,
    '',
    '怎样判定:',
    '- referenceAnswer 写这道题的判定要点：正确答案是什么、哪些步骤或写法必须出现、常见的错法怎样算。一两句话',
    '- 有标准答案以标准答案为准；没有标准答案时，以题目本身的要求和多数学生的作答推定，并在要点末尾注明「（AI 拟定）」',
    '- 不要照抄学生的作答，也不要被个别做错的学生带偏',
    '- fullMark: 卷面或作业要求标了分值就按标；平时作业通常不计分，没有标注时每小题给 10',
    '- type: "objective"=客观（选择/判断/填空/连线），"subjective"=主观（计算/解答/作文/论述）',
    ...(briefText ? ['', `作业要求（教师写的，优先于你自己的推定）：${briefText}`] : []),
    '',
    '输出格式:',
    '{"questions":[{"title":"第 1 题","type":"objective","fullMark":10,"referenceAnswer":"答案与判定要点"}]}',
    '- 只输出上述 JSON，不要 markdown 代码块标记',
  ].join('\n')
}

/**
 * 解析模型输出为量规: 容错阶梯同 llm-json;题名空白/重复丢弃、满分非法给默认值并
 * 钳制 ≤1000;id 从 q-1 顺排、order 连号;题目数超过上限只留前面的;一条都没有抛错。
 */
export function parseHomeworkRubricResponse(text: string): RubricQuestion[] {
  const parsed = parseLlmJson(text, '拟定输出')
  const rawQuestions = (parsed as { questions?: unknown })?.questions
  if (!Array.isArray(rawQuestions)) throw new Error('没有拟定出任何题目')
  const seenTitles = new Set<string>()
  const questions: RubricQuestion[] = []
  for (const raw of rawQuestions) {
    if (questions.length >= HOMEWORK_RUBRIC_MAX_QUESTIONS) break
    if (typeof raw !== 'object' || raw === null) continue
    const r = raw as Record<string, unknown>
    const title = typeof r.title === 'string' ? r.title.trim() : ''
    if (title.length === 0 || seenTitles.has(title)) continue
    seenTitles.add(title)
    let fullMark = Number(r.fullMark)
    if (!Number.isFinite(fullMark) || fullMark <= 0) fullMark = DEFAULT_QUESTION_MARK
    fullMark = Math.min(fullMark, 1000)
    const type: RubricQuestion['type'] =
      r.type === 'objective' || r.type === 'subjective' ? r.type : undefined
    const referenceAnswer =
      typeof r.referenceAnswer === 'string' && r.referenceAnswer.trim().length > 0
        ? r.referenceAnswer.trim()
        : undefined
    questions.push({
      id: `q-${questions.length + 1}`,
      title,
      type,
      fullMark,
      referenceAnswer,
      order: questions.length + 1,
    })
  }
  if (questions.length === 0) throw new Error('没有拟定出任何题目')
  return questions
}

/**
 * 抽样用来拟定标准的作业页(纯函数): 按卷的顺序取页,最多 3 份卷、合计不超过 8 页;
 * 首份尽量给全,剩余名额给下一份。有归属的卷排在认不出是谁的卷前面。不改入参。
 */
export function pickHomeworkSampleFiles(papers: GradingPaper[]): PaperFile[] {
  const usable = (Array.isArray(papers) ? papers : []).filter(
    (p) => p && Array.isArray(p.files) && p.files.length > 0,
  )
  // 归属明确的学生作业更能代表「这份作业长什么样」;稳定的两段拼接保持各自原顺序
  const ordered = [
    ...usable.filter((p) => p.studentName != null),
    ...usable.filter((p) => p.studentName == null),
  ]
  const out: PaperFile[] = []
  for (const paper of ordered.slice(0, HOMEWORK_RUBRIC_SAMPLE_PAPERS)) {
    for (const file of paper.files) {
      if (out.length >= HOMEWORK_RUBRIC_SAMPLE_PAGES) return out
      out.push(file)
    }
  }
  return out
}

// ===== 拟定评分标准(有状态: 一次模型调用) =====

export interface DraftHomeworkRubricDeps {
  /** 读卷面图;生产走入模体积预算的统一出口,测试注入 */
  loadImages: (taskId: string, files: PaperFile[]) => Promise<ModelImagePart[]>
}

/**
 * 从学生作业拟定评分标准(一次视觉调用): 抽样作业页 + 作业要求 → 量规。
 * 没有可用的作业、模型输出解析不了、被中止都直接抛错,由调用方让任务回到就绪。
 */
export async function draftHomeworkRubric(
  task: GradingTask,
  model: Model<Api>,
  apiKey: string,
  signal: AbortSignal | undefined,
  deps: DraftHomeworkRubricDeps = { loadImages: loadPaperImageParts },
): Promise<RubricQuestion[]> {
  const files = pickHomeworkSampleFiles(task.papers)
  if (files.length === 0) throw new Error('没有可用来拟定标准的作业(先导入学生作业)')
  const images = await deps.loadImages(task.id, files)
  const messages: Message[] = [
    {
      role: 'user',
      content: [
        ...images,
        { type: 'text', text: '请根据这几份学生作业拟定评分标准，只输出 JSON。' },
      ],
      timestamp: Date.now(),
    },
  ]
  const assistant = await completeGradingCall(
    model,
    { systemPrompt: buildHomeworkRubricPrompt(task.homeworkBrief), messages },
    {
      apiKey,
      maxTokens: Math.min(DRAFT_MAX_TOKENS, model.maxTokens || DRAFT_MAX_TOKENS),
      signal,
    },
  )
  if (assistant.stopReason === 'aborted') throw new Error('已中止')
  const rubric = parseHomeworkRubricResponse(extractAssistantText(assistant))
  log(
    'info',
    'grading',
    `homework rubric drafted: ${rubric.length} questions from ${files.length} pages (${model.provider}/${model.id})`,
  )
  return rubric
}

// ===== 讲评建议 =====

/** 构造讲评建议的 system prompt: 只给统计与名单(按题情况、未交、订正清单、作业要求),不给图 */
export function buildHomeworkNotesPrompt(stats: HomeworkStats, brief?: string): string {
  const briefText = brief?.trim() ?? ''
  return [
    '你是这位老师的助教。下面是一次日常作业的批改结果统计，请写一段给老师看的讲评建议：先说最值得集体讲评的一两道题（错在哪里、怎么讲），再提一句需要个别跟进的学生。面向老师、口语一点，不要套话，200 字以内，不要标题、不要列表、不要 markdown。',
    '',
    `已交 ${stats.submitted.length} 人。`,
    // 没有名单(重改那条路)不能写「无」—— 模型会当成全班都交了
    `未交: ${
      stats.rosterCount === 0
        ? '未统计(没有名单)'
        : stats.missing.length > 0
          ? stats.missing.join('、')
          : '无'
    }`,
    stats.unassigned > 0 ? `还有 ${stats.unassigned} 份没认出是谁的，没算进统计。` : '',
    stats.failed > 0 ? `有 ${stats.failed} 份批改失败，没算进统计。` : '',
    '',
    '按题情况(已批份数 / 没得满分的人数 / 其中 0 分的人数):',
    ...stats.questions.map(
      (q, i) =>
        `${i + 1}. ${q.title}: 已批 ${q.graded} 份, ${q.notFull} 人没得满分, 其中 ${q.zero} 人 0 分`,
    ),
    '',
    `订正: ${
      stats.corrections.length > 0
        ? `\n${stats.corrections
            .map((c) => `- ${c.studentName}: ${c.questions.map((q) => q.title).join('、')}`)
            .join('\n')}`
        : '无'
    }`,
    ...(briefText ? ['', `作业要求: ${briefText}`] : []),
  ].join('\n')
}

/** 讲评建议落库前的清洗: 整段围栏剥掉、去首尾空白、过长截断;空输出给空串 */
export function cleanHomeworkNotes(text: string): string {
  // 两头都已去过空白: trimmed 自己就是,围栏里的内容由 extractFirstCodeFence 去过
  const trimmed = text.trim()
  const unfenced = trimmed.startsWith('```') ? extractFirstCodeFence(trimmed) : trimmed
  return unfenced.length > HOMEWORK_NOTES_MAX_CHARS
    ? `${unfenced.slice(0, HOMEWORK_NOTES_MAX_CHARS)}…`
    : unfenced
}

/**
 * 生成讲评建议(一次纯文本调用): 按题统计 + 名单 → 一小段文字。
 * 返回空串表示模型没写出东西(调用方据此不落库);调用失败原样抛给调用方。
 */
export async function generateHomeworkNotes(
  task: GradingTask,
  rosterNames: readonly string[],
  model: Model<Api>,
  apiKey: string,
  signal?: AbortSignal,
): Promise<string> {
  const stats = buildHomeworkStats(task, rosterNames)
  const messages: Message[] = [
    { role: 'user', content: [{ type: 'text', text: '请写讲评建议。' }], timestamp: Date.now() },
  ]
  const assistant = await completeGradingCall(
    model,
    { systemPrompt: buildHomeworkNotesPrompt(stats, task.homeworkBrief), messages },
    { apiKey, maxTokens: Math.min(NOTES_MAX_TOKENS, model.maxTokens || NOTES_MAX_TOKENS), signal },
  )
  if (assistant.stopReason === 'aborted') throw new Error('已中止')
  return cleanHomeworkNotes(extractAssistantText(assistant))
}
