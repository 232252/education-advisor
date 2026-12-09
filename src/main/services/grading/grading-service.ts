// =============================================================
// Grading Service — AI 批改任务存储
// 存储于 <appData>/grading/
//   - tasks/<taskId>.json        任务(量规+试卷记录+AI结果+复核)
//   - files/<taskId>/<stored>    试卷扫描件(图片,每任务独立目录)
// 并发: 按任务串行化写队列(防 lost update,口径同 academic-service);
//       状态机与量规编辑窗口在此校验,IPC 层只做入参类型检查。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import type { PageQuad } from '@shared/grading-geometry'
import { isHomeworkTask, normalizeGradingKind } from '@shared/grading-helpers'
import type {
  AiGradeResult,
  GradingPaper,
  GradingStrategy,
  GradingStrictness,
  GradingTask,
  GradingTaskKind,
  GradingTaskStatus,
  OverlayPrintSettings,
  PaperIdentityRecord,
  RubricQuestion,
  TeacherReview,
} from '@shared/types'
import { atomicWrite } from '../../utils/atomic-write'
import { log } from '../../utils/logger'
import { getAppPaths } from '../paths'
import { createOverlayStore, type OverlayStore, type OverlayTemplateInput } from './overlay-store'
import { createPaperIntake, type ImportBatch, type PaperIntake } from './paper-intake'
import { createPaperStore, type PaperSnapshotInput, type PaperStore } from './paper-store'
import { createPublishStore, type PublishStore, type PublishTaskResult } from './publish-task'
import {
  createGradingStoragePaths,
  type GradingStoragePaths,
  isSafeStoredName,
  paperFilePath,
  paperMimeFromName,
  taskFilesDir,
  taskJsonPath,
  taskTemplateDir,
} from './storage-layout'
import {
  assertExamDate,
  assertGradingKind,
  assertGradingMode,
  assertGradingStrategy,
  assertPaperId,
  assertTaskId,
  newGradingId,
  normalizeHomeworkBrief,
  validateRubric,
} from './task-guards'

/** 状态机合法迁移 */
const ALLOWED_TRANSITIONS: Record<GradingTaskStatus, GradingTaskStatus[]> = {
  draft: ['ready'],
  ready: ['grading', 'draft'],
  grading: ['review', 'ready'], // ready = 批改中止/全部失败回退
  review: ['published', 'grading'],
  published: ['review', 'grading'], // 重改 = 重跑 AI 后回复核再重新发布
}

// batch148: 入参/落盘名守卫统一到 task-guards(纯函数,可单独测试);
// 取值域复用 prompt-shared 的 GRADING_MODES,不再是本文件里的第二份枚举。

class GradingService {
  /** 存储布局(纯路径);文件系统读写仍在本类,便于错误处理集中 */
  private readonly paths: GradingStoragePaths
  /** 套打字段落库(四点/打印设置/母版),依赖注入便于单测 */
  private readonly overlay: OverlayStore
  /** 发布落学业管线(建考试/对账/upsert),依赖注入便于单测 */
  private readonly publish: PublishStore
  /** 试卷级字段写入(身份/快照/复核),依赖注入便于单测 */
  private readonly papers: PaperStore
  /** 试卷扫描件导入(展开/校验/拷贝/登记),依赖注入便于单测 */
  private readonly intake: PaperIntake
  /** 按任务串行化的写队列 */
  private writeQueues: Map<string, Promise<unknown>> = new Map()

  constructor() {
    const appPaths = getAppPaths()
    this.paths = createGradingStoragePaths(appPaths.gradingDir)
    const saveTask = (id: string, task: GradingTask) =>
      atomicWrite(this.taskPath(id), JSON.stringify(task, null, 2))
    this.overlay = createOverlayStore({
      getTask: (id) => this.getTask(id),
      saveTask,
      withTaskLock: (id, fn) => this.withTaskLock(id, fn),
    })
    this.publish = createPublishStore({
      getTask: (id) => this.getTask(id),
      saveTask,
      withTaskLock: (id, fn) => this.withTaskLock(id, fn),
    })
    this.papers = createPaperStore({
      getTask: (id) => this.getTask(id),
      saveTask,
      withTaskLock: (id, fn) => this.withTaskLock(id, fn),
    })
    this.intake = createPaperIntake({
      getTask: (id) => this.getTask(id),
      saveTask,
      withTaskLock: (id, fn) => this.withTaskLock(id, fn),
      taskFilesDir: (id) => this.taskFilesDir(id),
    })
    // 不在构造函数中创建目录,延迟到首次写入(口径同 academic-service)
  }

  private taskPath(id: string): string {
    return taskJsonPath(this.paths, id)
  }

  private taskFilesDir(id: string): string {
    return taskFilesDir(this.paths, id)
  }

  private async ensureDirs(): Promise<void> {
    await fsp.mkdir(this.paths.tasksDir, { recursive: true })
  }

  private async withTaskLock<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.writeQueues.get(taskId) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    this.writeQueues.set(
      taskId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    )
    return run
  }

  /**
   * 公开的任务串行锁入口: 供任务级多步操作(如母版标定的文件替换+落库)
   * 纳入与内部写操作同一队列,防跨调用并发交错。
   * 注意: fn 内不得再调本服务其他 withTaskLock 方法(队列非重入,会死锁)。
   */
  runWithTaskLock<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
    return this.withTaskLock(taskId, fn)
  }

  // ===== 读 =====

  /** 任务列表(按更新时间倒序) */
  async listTasks(): Promise<GradingTask[]> {
    let files: string[]
    try {
      files = await fsp.readdir(this.paths.tasksDir)
    } catch {
      return []
    }
    const tasks: GradingTask[] = []
    for (const file of files) {
      if (!file.endsWith('.json')) continue
      try {
        const content = await fsp.readFile(path.join(this.paths.tasksDir, file), 'utf-8')
        const parsed: unknown = JSON.parse(content)
        // batch51: 合法 JSON 但非对象(null/123/[])会在 try 外的 sort 读
        // updatedAt 时崩溃,一个坏文件拖垮整个列表 — 入列前校验形状。
        // batch105: {} 也是对象但缺 id/name/papers,入列后渲染端
        // task.papers.length TypeError 整页崩 — 关键字段一并校验。
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          typeof (parsed as GradingTask).id === 'string' &&
          typeof (parsed as GradingTask).name === 'string' &&
          Array.isArray((parsed as GradingTask).papers)
        ) {
          tasks.push(parsed as GradingTask)
        }
      } catch {
        // 跳过无法解析的文件(容错口径同 academic-service)
      }
    }
    return tasks.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
  }

  async getTask(id: string): Promise<GradingTask> {
    assertTaskId(id)
    try {
      const content = await fsp.readFile(this.taskPath(id), 'utf-8')
      const task = JSON.parse(content) as GradingTask
      // batch132: 损坏结构归一 — 历史任务 review:{}(缺 questions)时
      // effectiveQuestionScore 的 review?.questions[id] TypeError,
      // 发布/汇总/打印全链崩。块级补全与 listTasks 容错口径一致。
      if (Array.isArray(task.papers)) {
        for (const paper of task.papers) {
          if (paper.ai && !Array.isArray(paper.ai.questions)) {
            paper.ai.questions = []
          }
          if (paper.review) {
            if (!paper.review.questions || typeof paper.review.questions !== 'object') {
              paper.review.questions = {}
            }
          }
        }
      }
      return task
    } catch {
      throw new Error(`批改任务不存在: ${id}`)
    }
  }

  // ===== 任务 =====

  async createTask(input: {
    name: string
    semester: string
    classId?: string
    className?: string
    subjectId?: string
    examDate?: string
    gradingMode?: GradingStrictness
    gradingStrategy?: GradingStrategy
    /** 任务类型(缺省 exam);homework=日常作业 */
    kind?: GradingTaskKind
    /** 日常作业的作业要求(可没有) */
    homeworkBrief?: string
    rubric?: RubricQuestion[]
  }): Promise<GradingTask> {
    if (!input?.name || typeof input.name !== 'string' || input.name.trim().length === 0) {
      throw new Error('任务名不能为空')
    }
    if (!input?.semester || typeof input.semester !== 'string') {
      throw new Error('学期不能为空')
    }
    assertGradingMode(input.gradingMode)
    assertGradingStrategy(input.gradingStrategy)
    assertGradingKind(input.kind)
    const homeworkBrief = normalizeHomeworkBrief(input.homeworkBrief)
    const kind: GradingTaskKind = input.kind ?? 'exam'
    // batch97: 发布链直取 task.examDate 入 exams.json,入口同考试口径拒非法值
    assertExamDate(input.examDate)
    const rubric = input.rubric ?? []
    validateRubric(rubric)
    await this.ensureDirs()
    const now = new Date().toISOString()
    const task: GradingTask = {
      id: newGradingId('grading'),
      name: input.name.trim(),
      semester: input.semester,
      classId: input.classId,
      className: input.className,
      subjectId: input.subjectId,
      examDate: input.examDate,
      status: 'draft',
      gradingMode: input.gradingMode,
      // 日常作业量大、不发布成绩: 没选档位时默认快改(考试卷的缺省仍是 standard,由读取侧归一)
      gradingStrategy: input.gradingStrategy ?? (kind === 'homework' ? 'fast' : undefined),
      kind,
      homeworkBrief,
      rubric,
      papers: [],
      createdAt: now,
      updatedAt: now,
    }
    await atomicWrite(this.taskPath(task.id), JSON.stringify(task, null, 2))
    log('info', 'grading', `task created: ${task.id} (${task.name})`)
    return task
  }

  /**
   * 更新任务元数据/量规。量规在 AI 批改开始(grading)后锁定 ——
   * 已产出的逐题结果必须始终对应一套稳定量规。
   */
  async updateTask(
    id: string,
    patch: Partial<
      Pick<
        GradingTask,
        | 'name'
        | 'semester'
        | 'classId'
        | 'className'
        | 'subjectId'
        | 'examDate'
        | 'gradingMode'
        | 'gradingStrategy'
        | 'kind'
        | 'homeworkBrief'
        | 'rubric'
      >
    >,
  ): Promise<GradingTask> {
    assertTaskId(id)
    return this.withTaskLock(id, async () => {
      const task = await this.getTask(id)
      if (task.status === 'grading') {
        throw new Error('AI 批改进行中,任务不可编辑')
      }
      if (patch.rubric !== undefined) {
        if (task.status === 'published' || task.status === 'review') {
          throw new Error('已有批改结果,量规锁定(如需修改请新建任务)')
        }
        validateRubric(patch.rubric)
      }
      if (patch.kind !== undefined) {
        assertGradingKind(patch.kind)
        // 考试卷的成绩进学业分析、日常作业不发布: 已有批改结果后改类型,这些结果的去向就自相矛盾
        if (
          patch.kind !== normalizeGradingKind(task.kind) &&
          (task.status === 'review' || task.status === 'published')
        ) {
          throw new Error('已有批改结果,任务类型不可修改(如需修改请新建任务)')
        }
        task.kind = patch.kind
      }
      if (patch.homeworkBrief !== undefined) {
        task.homeworkBrief = normalizeHomeworkBrief(patch.homeworkBrief)
      }
      if (patch.gradingMode !== undefined) {
        assertGradingMode(patch.gradingMode)
        task.gradingMode = patch.gradingMode
      }
      if (patch.gradingStrategy !== undefined) {
        assertGradingStrategy(patch.gradingStrategy)
        task.gradingStrategy = patch.gradingStrategy
      }
      if (patch.name !== undefined) {
        if (typeof patch.name !== 'string' || patch.name.trim().length === 0) {
          throw new Error('任务名不能为空')
        }
        task.name = patch.name.trim()
      }
      if (patch.semester !== undefined) {
        if (typeof patch.semester !== 'string' || patch.semester.trim().length === 0) {
          throw new Error('学期不能为空')
        }
        task.semester = patch.semester
      }
      for (const key of ['classId', 'className', 'subjectId'] as const) {
        const value = patch[key]
        if (value === undefined || typeof value === 'string') {
          task[key] = value
        }
      }
      // batch97: examDate 非 undefined 必须是真实历法日期字符串 —
      // 原 typeof 守卫对 number/伪日期静默忽略(教师以为已改),明确报错。
      if ('examDate' in patch) {
        assertExamDate(patch.examDate)
        task.examDate = patch.examDate
      }
      if (patch.rubric !== undefined) {
        task.rubric = patch.rubric
        // 教师动手改过评分标准,之后就不再是「AI 拟定」的了
        task.rubricDraftedByAi = undefined
      }
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(id), JSON.stringify(task, null, 2))
      return task
    })
  }

  /** 日常作业专属的操作入口: 别的任务类型一律拒绝 */
  private assertHomework(task: GradingTask, action: string): void {
    if (!isHomeworkTask(task)) throw new Error(`只有日常作业可以${action}`)
  }

  /**
   * 日常作业: 把 AI 从学生作业拟定的评分标准写进量规,并标上「AI 拟定」。
   * 由批改作业在开批后调用(任务处于 grading 态,所以这里不拦 grading);
   * 一条题目都没有算拟定失败,由调用方让任务回到就绪。
   */
  async saveAiDraftedRubric(taskId: string, rubric: RubricQuestion[]): Promise<GradingTask> {
    assertTaskId(taskId)
    if (!Array.isArray(rubric) || rubric.length === 0) {
      throw new Error('没有拟定出任何题目')
    }
    validateRubric(rubric)
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      this.assertHomework(task, '由 AI 拟定评分标准')
      task.rubric = rubric
      task.rubricDraftedByAi = true
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  /** 日常作业: 讲评建议落库(批改作业收尾时写,任务处于 grading 态);空白表示清掉 */
  async saveHomeworkNotes(taskId: string, notes: string): Promise<GradingTask> {
    assertTaskId(taskId)
    if (typeof notes !== 'string') throw new Error('讲评建议必须是字符串')
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      this.assertHomework(task, '写讲评建议')
      const trimmed = notes.trim()
      task.homeworkNotes = trimmed.length > 0 ? trimmed : undefined
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  /** 考试卷: 批完结果摘要落库(批改作业收尾时写,任务处于 grading 态);空白表示清掉 */
  async saveCompletionSummary(taskId: string, summary: string): Promise<GradingTask> {
    assertTaskId(taskId)
    if (typeof summary !== 'string') throw new Error('结果摘要必须是字符串')
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      if (isHomeworkTask(task)) throw new Error('只有考试卷可以写结果摘要')
      const trimmed = summary.trim()
      task.completionSummary = trimmed.length > 0 ? trimmed : undefined
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  /**
   * 日常作业换标准重批: 量规换成新的一份,清掉全部批改结果与复核,任务回到就绪。
   * 已有的分数对应的是旧标准的题目 id,留着会与量规对不上 —— 考试卷只能新建任务,
   * 日常作业的标准常由 AI 拟定、教师批完后才发现要改,所以给这条路。
   * 还没批过的任务(draft / ready)等同于直接改量规。
   */
  async replaceHomeworkRubric(taskId: string, rubric: RubricQuestion[]): Promise<GradingTask> {
    assertTaskId(taskId)
    if (!Array.isArray(rubric) || rubric.length === 0) {
      throw new Error('评分标准不能没有题目')
    }
    validateRubric(rubric)
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      if (task.status === 'grading') throw new Error('AI 批改进行中,任务不可编辑')
      this.assertHomework(task, '换标准重批')
      if (task.status === 'published') throw new Error('任务已发布,不可换标准重批')
      task.rubric = rubric
      task.rubricDraftedByAi = undefined
      task.homeworkNotes = undefined
      for (const paper of task.papers) {
        paper.ai = undefined
        paper.aiSecondary = undefined
        paper.disputedQuestions = undefined
        paper.review = undefined
        paper.error = undefined
        if (paper.status === 'graded' || paper.status === 'failed') {
          paper.status = paper.studentName === null ? 'unassigned' : 'pending'
        }
      }
      if (task.status === 'review') task.status = 'ready'
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  async deleteTask(id: string): Promise<void> {
    assertTaskId(id)
    // batch59: 纳入按任务写队列 — 原直接 rm 与在途 importPapers 并发时,
    // 导入末尾 atomicWrite 重建任务 JSON/mkdir 重建文件目录,已删任务复活。
    await this.withTaskLock(id, async () => {
      await fsp.rm(this.taskPath(id), { force: true })
      await fsp.rm(this.taskFilesDir(id), { recursive: true, force: true })
      log('info', 'grading', `task deleted: ${id}`)
    })
  }

  async setStatus(id: string, status: GradingTaskStatus): Promise<GradingTask> {
    assertTaskId(id)
    return this.withTaskLock(id, async () => {
      const task = await this.getTask(id)
      if (task.status === status) return task
      if (!ALLOWED_TRANSITIONS[task.status].includes(status)) {
        throw new Error(`非法状态迁移: ${task.status} → ${status}`)
      }
      task.status = status
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(id), JSON.stringify(task, null, 2))
      return task
    })
  }

  // ===== 试卷 =====

  /** 导入试卷扫描件(展开/校验/拷贝/登记) — 实现在 paper-intake.ts */
  async importPapers(taskId: string, batches: ImportBatch[]): Promise<GradingTask> {
    assertTaskId(taskId)
    return this.intake.importPapers(taskId, batches)
  }
  async assignPaper(
    taskId: string,
    paperId: string,
    studentName: string | null,
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      const paper = this.findPaper(task, paperId)
      paper.studentName = studentName && studentName.trim().length > 0 ? studentName.trim() : null
      if (paper.studentName === null) {
        paper.status = 'unassigned'
      } else if (paper.status === 'unassigned') {
        paper.status = 'pending'
      }
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  async removePaper(taskId: string, paperId: string): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      // batch105: 批改中禁删卷(importPapers 有守卫此处漏网) — 删物理文件
      // 致管线读图失败,savePaperError 对已删卷再抛"试卷不存在"。
      if (task.status === 'grading') {
        throw new Error('AI 批改进行中,不可删除试卷')
      }
      const idx = task.papers.findIndex((p) => p.id === paperId)
      if (idx < 0) throw new Error(`试卷不存在: ${paperId}`)
      const [removed] = task.papers.splice(idx, 1)
      for (const f of removed.files) {
        await fsp.rm(path.join(this.taskFilesDir(taskId), f.storedName), { force: true })
      }
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  /**
   * 多页归组合并: 把 source 卷的全部文件按导入顺序追加到 anchor 卷,
   * source 记录从任务中移除。纯记录转移 —— 物理文件不删不移(仍按
   * storedName 留在 files/<taskId>/,paperFilePath 照常可读),绝不走
   * removePaper 的删文件路径。anchor 已有 AI 结果(补录场景)拒绝合并;
   * source 已批改的结果也拒绝(合并会静默丢掉已批分数)。
   */
  async appendPaperPages(taskId: string, anchorId: string, sourceId: string): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(anchorId)
    assertPaperId(sourceId)
    if (anchorId === sourceId) throw new Error('anchor 与 source 不能是同一份试卷')
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      // batch105: 批改中禁合并(与 removePaper 同口径) — 管线正在读图,
      // 记录转移会让后续 saveAiResult 找不到 source 卷。
      if (task.status === 'grading') {
        throw new Error('AI 批改进行中,不可合并试卷')
      }
      const anchor = this.findPaper(task, anchorId)
      const source = this.findPaper(task, sourceId)
      if (anchor.ai) {
        throw new Error(`试卷 ${anchorId} 已有批改结果,不能自动合并续页(请人工处理补录)`)
      }
      if (source.ai) {
        throw new Error(`试卷 ${sourceId} 已有批改结果,不能作为续页并入(请人工处理)`)
      }
      if (source.files.length === 0) throw new Error('来源试卷没有扫描件,无页可合并')
      anchor.files.push(...source.files)
      const idx = task.papers.findIndex((p) => p.id === sourceId)
      task.papers.splice(idx, 1)
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      log(
        'info',
        'grading',
        `paper pages merged: ${sourceId} → ${anchorId} (${source.files.length} files, ${task.id})`,
      )
      return task
    })
  }

  // ===== 批改结果 =====

  /** AI 结果落库(P3 管线逐份调用);分数越界在入口即拒;双评附第二模型结果与分歧清单 */
  async saveAiResult(
    taskId: string,
    paperId: string,
    result: AiGradeResult,
    extras?: { aiSecondary?: AiGradeResult; disputedQuestions?: string[] },
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      const paper = this.findPaper(task, paperId)
      if (paper.status !== 'pending' && paper.status !== 'failed') {
        throw new Error(`试卷状态 ${paper.status} 不可写入 AI 结果`)
      }
      const fullMarkById = new Map(task.rubric.map((q) => [q.id, q.fullMark]))
      for (const q of result.questions) {
        const full = fullMarkById.get(q.questionId)
        if (full === undefined) {
          throw new Error(`AI 结果含未知题目: ${q.questionId}`)
        }
        if (!Number.isFinite(q.score) || q.score < 0 || q.score > full) {
          throw new Error(`AI 分数越界 [0, ${full}]: ${q.questionId} = ${q.score}`)
        }
      }
      if (extras?.aiSecondary) {
        for (const q of extras.aiSecondary.questions) {
          const full = fullMarkById.get(q.questionId)
          if (full === undefined) {
            throw new Error(`双评第二模型结果含未知题目: ${q.questionId}`)
          }
          if (!Number.isFinite(q.score) || q.score < 0 || q.score > full) {
            throw new Error(`双评第二模型分数越界 [0, ${full}]: ${q.questionId} = ${q.score}`)
          }
        }
      }
      // 主结果必须覆盖量规全部题目(兜住 fast 档输出截断等路径): 缺题的结果
      // 落库后会以"部分和当总分"发布,显式拒绝 → 该卷标 failed 可重试。
      // 位置须在 aiSecondary 校验之后(双评用例靠第二模型的未知/越界报错),
      // 且 aiSecondary 本身不做覆盖校验(mergeDualResults 容忍第二模型缺题)。
      const coveredIds = new Set(result.questions.map((q) => q.questionId))
      const missingIds = task.rubric.filter((q) => !coveredIds.has(q.id)).map((q) => q.id)
      if (missingIds.length > 0) {
        throw new Error(`AI 结果缺少量规题目: ${missingIds.join('、')}`)
      }
      paper.ai = result
      paper.aiSecondary = extras?.aiSecondary
      paper.disputedQuestions =
        extras?.disputedQuestions && extras.disputedQuestions.length > 0
          ? extras.disputedQuestions
          : undefined
      paper.error = undefined
      paper.status = 'graded'
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  /** 批改失败记录(P3 管线 catch 路径) */
  async savePaperError(taskId: string, paperId: string, error: string): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      const paper = this.findPaper(task, paperId)
      paper.status = 'failed'
      paper.error = error
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  /**
   * 重改前置重置: 清掉上次的 AI 结果/复核/失败原因,回到 pending。
   * 归属(studentName/identity)与扫描件保留;已发布任务重改后需重新发布。
   */
  async resetPaperForRegrade(taskId: string, paperId: string): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      if (task.status === 'grading') throw new Error('任务正在批改中,不能重改')
      const paper = this.findPaper(task, paperId)
      if (paper.files.length === 0) throw new Error('该试卷没有扫描件,无法重改')
      paper.ai = undefined
      paper.aiSecondary = undefined
      paper.disputedQuestions = undefined
      paper.review = undefined
      paper.error = undefined
      paper.status = 'pending'
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  /** 回滚单份试卷到给定快照(批改重试链路用) — 校验/落盘在 paper-store */
  async applyPaperSnapshot(
    taskId: string,
    paperId: string,
    snap: PaperSnapshotInput,
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    return this.papers.applySnapshot(taskId, paperId, snap)
  }

  /** 卷面身份识别留痕(不改 status/studentName) — 校验/落盘在 paper-store */
  async savePaperIdentity(
    taskId: string,
    paperId: string,
    identity: PaperIdentityRecord,
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    return this.papers.saveIdentity(taskId, paperId, identity)
  }
  // ===== 套打回写(定位四点/设置) =====

  /** 套打定位四点落库(页下标对齐;自动检测/人工四点共用)。
   *  单页不可用存 null(渲染层显示失败列表);整份无文件抛错。 */
  async saveOverlayQuads(
    taskId: string,
    paperId: string,
    quads: Array<PageQuad | null>,
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    // batch161: 校验/归一/落盘在 overlay-store(纯依赖注入,可内存测试)
    return this.overlay.saveQuads(taskId, paperId, quads)
  }
  /** 套打设置落库(纸张规格 + 试打校准);打印属读侧操作,不限任务状态 */
  async saveOverlayPrintSettings(
    taskId: string,
    patch: OverlayPrintSettings,
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    return this.overlay.savePrintSettings(taskId, patch)
  }
  /** 教师复核落库(分数越界拒收,口径同 AI 结果) — 校验/落盘在 paper-store */
  async saveReview(taskId: string, paperId: string, review: TeacherReview): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    return this.papers.saveReview(taskId, paperId, review)
  }
  /** 母版样卷目录(files/<taskId>/template/) */
  templateDirPath(taskId: string): string {
    assertTaskId(taskId)
    return taskTemplateDir(this.paths, taskId)
  }

  /**
   * 母版标定落库: 文件档案 + 每页四点 + 逐题作答区。
   * 深校验(quads 走 sanitizeQuad;boxes 坐标钳制 0-1 且题号须在量规内)。
   */
  async saveOverlayTemplate(
    taskId: string,
    template: OverlayTemplateInput,
    opts?: { skipLock?: boolean },
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    return this.overlay.saveTemplate(taskId, template, opts)
  }
  /** 试卷扫描件的绝对路径(预览/P3 批改读取用) */
  paperFilePath(taskId: string, storedName: string): string {
    assertTaskId(taskId)
    // batch151: 落盘名安全判定统一走 storage-layout.isSafeStoredName
    // (原内联三条 includes,与导入侧清洗口径各写一套)
    if (!isSafeStoredName(storedName)) {
      throw new Error('非法存储文件名')
    }
    return paperFilePath(this.paths, taskId, storedName)
  }

  /** 读取试卷扫描件为 base64(复核工作台经 IPC 预览;文件导入时已限 25MB) */
  async readPaperFile(
    taskId: string,
    storedName: string,
  ): Promise<{ mime: string; base64: string }> {
    const filePath = this.paperFilePath(taskId, storedName)
    const buf = await fsp.readFile(filePath)
    // batch151: MIME 走统一映射(原按扩展名拼 `image/xyz`,未知扩展名会拼出非法 MIME)
    return { mime: paperMimeFromName(storedName), base64: buf.toString('base64') }
  }

  /**
   * 发布批改结果进学业管线(review|published → published):
   * 首次发布创建考试并回填 publishedExamId;重复发布按
   * (examId, subjectId) 幂等 upsert。返回发布份数与跳过清单。
   */
  async publishTask(taskId: string): Promise<PublishTaskResult> {
    assertTaskId(taskId)
    // batch167: 发布链路(建考试→回填 examId→幽灵成绩对账→upsert→终态)抽到
    // publish-task.ts(依赖注入),此前整段无测试。
    return this.publish.publishTask(taskId)
  }
  private findPaper(task: GradingTask, paperId: string): GradingPaper {
    const paper = task.papers.find((p) => p.id === paperId)
    if (!paper) throw new Error(`试卷不存在: ${paperId}`)
    return paper
  }
}

export const gradingService = new GradingService()
