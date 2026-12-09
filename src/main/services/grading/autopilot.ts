// =============================================================
// grading/autopilot — 一键全包: 建任务 → 评分标准 → 导入 → 认人 → 开批
//
// 批改页的「完全交给 AI」(grading:autopilot)与对话工具 eaa_grading_from_files
// (经 batch-from-files 的薄包装)共用这一条编排。
//
// 两条规矩(ADR 0021):
//   1. 输入有问题就在建任务之前抛错, 不留半截任务;
//   2. 建好任务之后任何一步失败都不抛错丢下任务, 而是带着任务号、停在哪一步、
//      原因返回 —— 页面直接打开这个任务, 对话里的模型也拿得到任务号。
//
// 极致 AI 模式的费用确认永远保留: 对话链走教师确认框; 页面链只有在页面自己的
// 费用确认框点过之后才传 extremeConfirmed。本模块不认识页面, 只认这个标志。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { currentSemester } from '@shared/academic-time'
import type {
  AutopilotStage,
  GradingAutopilotFailure,
  GradingAutopilotOutcome,
} from '@shared/api/grading'
import {
  GRADING_STRATEGIES,
  GRADING_TASK_KINDS,
  type StudentCandidate,
} from '@shared/grading-helpers'
import type {
  GradingStrategy,
  GradingStrictness,
  GradingTaskKind,
  RubricQuestion,
} from '@shared/types'
import type { BrowserWindow } from 'electron'
import { errText } from '../../utils/err-text'
import { eaaBridge } from '../eaa-bridge'
import { requireTeacherConfirm } from '../teacher-confirm'
import { assertDualModelConfigured } from './dual-model-guard'
import { startGrading } from './grading-pipeline'
import { gradingService } from './grading-service'
import { identifyUnassignedPapers } from './identify-papers'
import { parseRosterFile } from './roster-file'
import { extractRubricFromSamples } from './rubric-extract'

export interface GradingAutopilotInput {
  name: string
  semester?: string
  className?: string
  examDate?: string
  /** 批改口径(给分松紧);缺省 normal */
  gradingMode?: GradingStrictness
  /**
   * 流程策略。缺省: 考试卷 standard / 日常作业 fast —— 都写进任务字段,
   * 页面上显示的档位与实际开批的一致。extreme 须先经教师确认(见 extremeConfirmed);
   * dual 未配置第二模型时直接失败。
   */
  gradingStrategy?: GradingStrategy
  /**
   * 任务类型。没给原卷时必须明说是日常作业(homework)—— 不替调用方猜:
   * 猜错了会把一次考试当成日常作业批,不出分数。
   */
  kind?: GradingTaskKind
  /** 日常作业的作业要求(一两句);考试卷忽略 */
  homeworkBrief?: string
  /** 原卷/答案扫描(图片或 PDF)。考试卷必须有; 日常作业可以不给(给了照旧从原卷抽) */
  samplePaths?: string[]
  /** 学生作业: 图片 / PDF / zip / 文件夹(文件夹按文件名自然顺序展开, 不递归) */
  homeworkPaths: string[]
  /** 花名册文件(xlsx/xls/csv/md/txt/yaml;缺省只用 eaa 学生名单,两者合并去重) */
  rosterPaths?: string[]
  autoPublish?: boolean
  /**
   * 页面链专用: 教师已经在页面自己的费用确认框里确认过极致模式的费用。
   * 对话工具没有这个参数, 照旧走教师确认框。
   */
  extremeConfirmed?: boolean
}

// ===== 花名册 =====

/** 文件花名册 + eaa 学生名单合并去重(姓名为准,别名并集,文件在前保持顺序) */
function mergeRosters(
  fromFiles: StudentCandidate[],
  fromBridge: StudentCandidate[],
): StudentCandidate[] {
  const byName = new Map<string, StudentCandidate>()
  for (const s of [...fromFiles, ...fromBridge]) {
    const existing = byName.get(s.name)
    if (!existing) {
      byName.set(s.name, {
        name: s.name,
        aliases: s.aliases && s.aliases.length > 0 ? [...s.aliases] : undefined,
      })
      continue
    }
    const aliases = [...new Set([...(existing.aliases ?? []), ...(s.aliases ?? [])])]
    existing.aliases = aliases.length > 0 ? aliases : undefined
  }
  return [...byName.values()]
}

/** eaa 学生名单(可按班级名过滤) */
export async function loadRoster(className?: string): Promise<StudentCandidate[]> {
  const result = await eaaBridge.execute<{
    students?: Array<{
      name?: string
      aliases?: string[]
      entity_id?: string
      groups?: string[]
      roles?: string[]
      class_id?: string
      class?: string
    }>
  }>({ command: 'list-students', args: [] })
  if (!result.success) return []
  const list = Array.isArray(result.data?.students) ? result.data.students : []
  const wanted = className?.trim()
  const out: StudentCandidate[] = []
  for (const s of list) {
    if (typeof s?.name !== 'string' || s.name.trim().length === 0) continue
    if (wanted) {
      const cls = (s.class_id ?? s.class ?? '').toString().trim()
      // 防呆: 精确匹配 — 子串匹配会让"二一班"混入"一班";
      // 空班级学生不得混入指定班级的名单。
      if (cls !== wanted) continue
    }
    // 卷面只会出现姓名/学号/考号: entity_id(十六进制)/群组/角色对身份匹配
    // 没有意义,混进别名反而污染编号匹配(09-13 实测 ent_xxx01 误中考号 01)。
    const aliases = (Array.isArray(s.aliases) ? s.aliases : []).filter(
      (a): a is string => typeof a === 'string' && a.trim().length > 0,
    )
    out.push({ name: s.name.trim(), aliases: aliases.length > 0 ? aliases : undefined })
  }
  return out
}

function toRubric(
  extracted: Array<{ title: string; fullMark: number; referenceAnswer?: string }>,
): RubricQuestion[] {
  return extracted.map((q, i) => ({
    id: `q-${i + 1}`,
    title: q.title,
    fullMark: q.fullMark,
    referenceAnswer: q.referenceAnswer,
    order: i + 1,
  }))
}

// ===== 作业路径: 文件夹展开 =====

/** 文件夹里当作业的文件类型(与试卷导入的白名单同口径; pdf/zip 导入时再展开) */
export const HOMEWORK_FOLDER_EXTENSIONS: ReadonlySet<string> = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.bmp',
  '.pdf',
  '.zip',
])

/** 文件名的自然顺序: 2.jpg 排在 10.jpg 前面; 大小写不敏感; 实在分不出先后按字典序定死 */
export function comparePaperFileNames(a: string, b: string): number {
  const natural = a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  if (natural !== 0) return natural
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * 作业路径里的文件夹展开成文件(按文件名自然顺序, 不递归); 文件原样保留; 重复的只留第一次。
 * 路径不存在、文件夹里没有作业都在这里报错 —— 都发生在建任务之前。
 */
export async function expandHomeworkPaths(paths: readonly string[]): Promise<string[]> {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (file: string): void => {
    // Windows 文件名不分大小写: 同一个文件换大小写写两遍也只导入一次
    const key = process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file)
    if (seen.has(key)) return
    seen.add(key)
    out.push(file)
  }
  for (const raw of paths) {
    const stat = await fsp.stat(raw).catch(() => null)
    if (!stat) throw new Error(`找不到文件或文件夹: ${raw}`)
    if (!stat.isDirectory()) {
      push(raw)
      continue
    }
    const entries = await fsp.readdir(raw, { withFileTypes: true })
    const files = entries
      .filter(
        (e) => e.isFile() && HOMEWORK_FOLDER_EXTENSIONS.has(path.extname(e.name).toLowerCase()),
      )
      .map((e) => e.name)
      .sort(comparePaperFileNames)
    if (files.length === 0) {
      throw new Error(`文件夹里没有作业(支持 ${[...HOMEWORK_FOLDER_EXTENSIONS].join('/')}): ${raw}`)
    }
    for (const file of files) push(path.join(raw, file))
  }
  return out
}

// ===== 编排 =====

function assertStrategyParam(strategy: GradingStrategy | undefined): void {
  if (strategy === undefined) return
  if (!(GRADING_STRATEGIES as string[]).includes(strategy)) {
    throw new Error(`非法批改模式: ${String(strategy)}(${GRADING_STRATEGIES.join('/')})`)
  }
}

/** 各步失败之后怎么办: 给对话里的模型与页面看的下一步 */
const STAGE_HINTS: Record<
  AutopilotStage,
  (ctx: { name: string; papers: number; error: string }) => string
> = {
  rubric: ({ name, error }) =>
    `没能从原卷认出题目与评分标准:${error}。任务「${name}」已经建好,可以到「批改作业」页打开它手动录入,或换一份清楚的原卷重试。`,
  import: ({ name, error }) =>
    `导入学生作业失败:${error}。任务「${name}」已经建好,可以到「批改作业」页手动导入。`,
  identify: ({ papers, error }) =>
    `识别卷面姓名失败:${error}。作业已导入 ${papers} 份,可以到「批改作业」页手动归组后开始批改。`,
  run: ({ name, papers, error }) =>
    `没能开始批改:${error}。任务「${name}」已经建好(导入 ${papers} 份),处理好之后到「批改作业」页打开它,点「开始 AI 批改」。`,
}

/**
 * 建任务 → 评分标准 → 导入 → 认人 → 标记就绪并开批。批改是异步作业,本函数在启动后立即返回。
 * 建任务之前的失败抛错; 建好任务之后的失败见 GradingAutopilotFailure。
 */
export async function runGradingAutopilot(
  input: GradingAutopilotInput,
  signal?: AbortSignal,
  win?: BrowserWindow | null,
): Promise<GradingAutopilotOutcome> {
  // ===== 建任务之前: 输入有问题就直接抛错, 不留半截任务 =====
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) throw new Error('任务名不能为空')
  if (input.kind !== undefined && !(GRADING_TASK_KINDS as readonly string[]).includes(input.kind)) {
    throw new Error(`非法任务类型: ${String(input.kind)}(${GRADING_TASK_KINDS.join('/')})`)
  }
  const samples = Array.isArray(input.samplePaths) ? input.samplePaths : []
  const kind: GradingTaskKind = input.kind ?? 'exam'
  if (samples.length === 0 && kind === 'exam') {
    throw new Error(
      input.kind === undefined
        ? '没有原卷/答案卷: 考试卷请提供原卷(sample_paths); 日常作业请把任务类型选为日常作业(kind=homework)'
        : '考试卷需要原卷/答案卷(sample_paths); 日常作业(kind=homework)可以不给',
    )
  }
  if (
    !Array.isArray(input.homeworkPaths) ||
    input.homeworkPaths.length === 0 ||
    input.homeworkPaths.some((p) => typeof p !== 'string' || p.length === 0)
  ) {
    throw new Error('请提供学生作业(homework_paths,支持照片/PDF/zip/文件夹)')
  }
  assertStrategyParam(input.gradingStrategy)
  const strategy: GradingStrategy =
    input.gradingStrategy ?? (kind === 'homework' ? 'fast' : 'standard')
  // 双评缺第二模型时在建任务前失败,避免落成 standard 再开批。
  assertDualModelConfigured(strategy)
  // 名册文件与作业路径都是输入: 坏了同样在建任务之前报
  const fromFiles: StudentCandidate[] = []
  for (const p of input.rosterPaths ?? []) {
    if (typeof p !== 'string' || p.trim().length === 0) continue
    fromFiles.push(...(await parseRosterFile(p)))
  }
  const homeworkFiles = await expandHomeworkPaths(input.homeworkPaths as string[])
  // 极致模式先等教师点确认(页面链已经在页面上确认过的除外),取消则不建任务、不开批。
  if (strategy === 'extreme' && input.extremeConfirmed !== true) {
    await requireTeacherConfirm({ kind: 'extreme-grading', detail: name }, signal)
  }
  const roster = mergeRosters(fromFiles, await loadRoster(input.className))

  // ===== 建任务: 从这里开始失败不丢任务 =====
  const semester = input.semester?.trim() || currentSemester()
  const task = await gradingService.createTask({
    name,
    semester,
    className: input.className?.trim() || undefined,
    examDate: kind === 'exam' ? input.examDate?.trim() || undefined : undefined,
    gradingMode: input.gradingMode,
    gradingStrategy: strategy,
    kind,
    homeworkBrief: kind === 'homework' ? input.homeworkBrief?.trim() || undefined : undefined,
  })
  let papers = 0
  const failed = (stage: AutopilotStage, err: unknown): GradingAutopilotFailure => {
    const error = errText(err)
    return {
      ok: false,
      taskId: task.id,
      taskName: task.name,
      stage,
      error,
      hint: `${STAGE_HINTS[stage]({ name: task.name, papers, error })}(任务 ID: ${task.id})`,
    }
  }

  let rubricQuestions = 0
  if (samples.length > 0) {
    try {
      // 样卷直接走 sample-ingest 摄取(图片/PDF/docx/md/txt;zip 由 isSampleExt 兜住)
      const extracted = await extractRubricFromSamples(samples)
      if (extracted.length === 0) throw new Error('没能从原卷认出任何题目')
      await gradingService.updateTask(task.id, { rubric: toRubric(extracted) })
      rubricQuestions = extracted.length
    } catch (err) {
      // 日常作业不靠量规也能批(开批时 AI 拟定): 原卷认不出来不算失败
      if (kind === 'exam') return failed('rubric', err)
    }
  }

  try {
    // 导入的返回值就是导入后的任务: 之后停在哪一步, 提示里都说得上「已导入几份」
    const imported = await gradingService.importPapers(
      task.id,
      homeworkFiles.map((file) => ({ files: [{ path: file }] })),
    )
    papers = Array.isArray(imported?.papers) ? imported.papers.length : homeworkFiles.length
  } catch (err) {
    return failed('import', err)
  }

  let assigned = 0
  let unresolved = 0
  let merged = 0
  let duplicates: string[] = []
  if (roster.length > 0) {
    try {
      const idn = await identifyUnassignedPapers(task.id, roster)
      assigned = idn.assigned
      unresolved = idn.unresolved
      merged = idn.merged
      duplicates = idn.duplicates
    } catch (err) {
      return failed('identify', err)
    }
  }

  let pending = 0
  let gradingStarted = false
  try {
    const latest = await gradingService.getTask(task.id)
    papers = latest.papers.length
    pending = latest.papers.filter((p) => p.studentName !== null).length
    if (latest.status === 'draft') {
      await gradingService.setStatus(task.id, 'ready')
    }
    if (pending > 0) {
      await startGrading(task.id, win ?? null, roster, { autoPublish: input.autoPublish !== false })
      gradingStarted = true
    }
  } catch (err) {
    return failed('run', err)
  }

  const warnings: string[] = []
  if (merged > 0) warnings.push(`已按卷面姓名自动合并 ${merged} 页续页到同名卷`)
  if (duplicates.length > 0) {
    warnings.push(
      `检测到 ${duplicates.length} 份疑似补录/重复卷(${[...new Set(duplicates)].join('、')})未并入,请到「批改作业」页人工处理`,
    )
  }
  const warningText = warnings.length > 0 ? `${warnings.join(';')}。` : ''
  const strategyNote = `批改模式 ${strategy}。`
  let hint: string
  if (gradingStarted) {
    hint =
      kind === 'homework'
        ? `${strategyNote}日常作业已开始 AI 批改(异步),不发布成绩;批完出作业汇总与讲评建议,用 eaa_grading_overview 看进度。${warningText}`
        : `${strategyNote}已开始 AI 批改(异步),用 eaa_grading_overview 看进度。批完会发批完汇报:有认不出、批改失败、把握低或双评分歧的卷时停在待复核、不自动发布,其余自动发布成绩。请到「批改作业」复核卷面批注。${warningText}`
  } else if (roster.length === 0) {
    hint =
      '花名册为空(eaa 学生名单为空且未提供可解析的 roster_paths):全部试卷未归组。' +
      '请先在「学生」页导入名册或提供花名册文件,再到「批改作业」页人工归组后再开始批改。'
  } else if (unresolved > 0 || pending === 0) {
    hint = `试卷已导入但未能全部对上学生姓名。请到「批改作业」页人工归组后再开始批改。${warningText}`
  } else {
    hint = `任务已创建。${warningText}`
  }

  return {
    ok: true,
    taskId: task.id,
    name: task.name,
    semester,
    kind,
    rubricQuestions,
    papers,
    assigned,
    unresolved,
    merged,
    duplicates,
    gradingStarted,
    autoPublish: input.autoPublish !== false,
    gradingStrategy: strategy,
    hint,
  }
}
