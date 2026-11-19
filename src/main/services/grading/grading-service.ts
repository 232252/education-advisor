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
import { isRealIsoDate } from '@shared/academic-time'
import { PAPER_SPECS, type PageQuad, quadIsUsable } from '@shared/grading-geometry'
import { GRADING_STRATEGIES } from '@shared/grading-helpers'
import { truncateUtf16Safe } from '@shared/text-truncate'
import type {
  AiGradeResult,
  GradingPaper,
  GradingStrategy,
  GradingStrictness,
  GradingTask,
  GradingTaskStatus,
  OverlayPrintSettings,
  PaperFile,
  PaperIdentityRecord,
  RubricQuestion,
  TeacherReview,
} from '@shared/types'
import { atomicWrite } from '../../utils/atomic-write'
import { log } from '../../utils/logger'
import { academicService } from '../academic-service'
import { getAppPaths } from '../paths'
import { expandImportBatches, withTempDir } from './archive-import'
import { buildPublishPayload, type PublishPayload } from './publish'

/** 允许落盘的图片扩展名(zip/pdf 会先展开成这些) */
const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp'])
/** 单文件上限 25MB(扫描件留足余量) */
const MAX_FILE_BYTES = 25 * 1024 * 1024
/** 单任务试卷份数上限 */
const MAX_PAPERS_PER_TASK = 300

/** 状态机合法迁移 */
const ALLOWED_TRANSITIONS: Record<GradingTaskStatus, GradingTaskStatus[]> = {
  draft: ['ready'],
  ready: ['grading', 'draft'],
  grading: ['review', 'ready'], // ready = 批改中止/全部失败回退
  review: ['published', 'grading'],
  published: ['review', 'grading'], // 重改 = 重跑 AI 后回复核再重新发布
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/** 合法批改口径(给分松紧) */
const GRADING_STRICTNESS: GradingStrictness[] = ['strict', 'normal', 'lenient']

/** 校验批改口径;undefined 放行(缺省 normal),非法值抛错 */
function assertGradingMode(mode: unknown): void {
  if (mode !== undefined && !GRADING_STRICTNESS.includes(mode as GradingStrictness)) {
    throw new Error(`非法批改口径: ${String(mode)}(strict/normal/lenient)`)
  }
}

/** 校验批改模式;undefined 放行(缺省 standard),非法值抛错 */
function assertGradingStrategy(strategy: unknown): void {
  if (strategy !== undefined && !(GRADING_STRATEGIES as string[]).includes(strategy as string)) {
    throw new Error(`非法批改模式: ${String(strategy)}(${GRADING_STRATEGIES.join('/')})`)
  }
}

/** 任务 id 白名单(防路径拼接攻击) */
function assertTaskId(id: string): void {
  if (!/^grading-[a-z0-9-]+$/i.test(id)) {
    throw new Error(`非法任务 id: ${id}`)
  }
}

function assertPaperId(id: string): void {
  if (!/^paper-[a-z0-9-]+$/i.test(id)) {
    throw new Error(`非法试卷 id: ${id}`)
  }
}

/** 存储文件名净化(保留中文,去路径分隔符等危险字符) */
function safeStoredName(name: string): string {
  const cleaned = name.replace(/[/\\:*?"<>|\s]+/g, '_')
  // batch97: 尾截 120 须码点安全 — 原 slice(-120) 切口落在 emoji 对中间
  // 时开头留孤立低代理: JSON 判不撞名但 Node 写盘归一 U+FFFD 物理同名,
  // 后页覆盖前页(batch51 碰撞守卫被绕过)。反转后走共享截断(单一来源)
  // 再反转还原: 截断点的高代理回退等价于尾段起点的低代理前移。
  return [...truncateUtf16Safe([...cleaned].reverse().join(''), 120)].reverse().join('')
}

/** batch97: examDate 门禁 — 发布链直取 task.examDate 入 exams.json,
 *  与考试入口(exam-handlers batch84)同口径: 非 undefined 必须是真实
 *  历法日期字符串。number 落盘会让渲染端 sortByDateDesc 抛 TypeError。 */
function assertExamDate(value: unknown): void {
  if (value === undefined) return
  if (typeof value !== 'string' || !isRealIsoDate(value.trim())) {
    throw new Error('examDate 必须是真实历法日期字符串(YYYY-MM-DD)')
  }
}

/** 入参对象形状检查(四点/校准等松散结构用) */
function isRecordLike(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

/** MIME 由扩展名推导(白名单已保证) */
function mimeFromExt(ext: string): string {
  switch (ext) {
    case '.png':
      return 'image/png'
    case '.webp':
      return 'image/webp'
    case '.bmp':
      return 'image/bmp'
    default:
      return 'image/jpeg'
  }
}

function validateRubric(rubric: RubricQuestion[]): void {
  if (!Array.isArray(rubric)) throw new Error('量规必须是数组')
  const seen = new Set<string>()
  for (const [i, q] of rubric.entries()) {
    if (!q || typeof q !== 'object') throw new Error(`量规[${i}] 必须是对象`)
    if (typeof q.id !== 'string' || q.id.length === 0) throw new Error(`量规[${i}].id 必须非空`)
    if (seen.has(q.id)) throw new Error(`量规 id 重复: ${q.id}`)
    seen.add(q.id)
    if (typeof q.title !== 'string' || q.title.trim().length === 0) {
      throw new Error(`量规[${i}].title 必须非空`)
    }
    if (!Number.isFinite(q.fullMark) || q.fullMark <= 0) {
      throw new Error(`量规[${i}].fullMark 必须为正数`)
    }
    if (typeof q.order !== 'number') throw new Error(`量规[${i}].order 必须为数字`)
    if (q.presetMarks !== undefined) {
      if (!Array.isArray(q.presetMarks)) throw new Error(`量规[${i}].presetMarks 必须是数组`)
      for (const [j, m] of q.presetMarks.entries()) {
        if (!m || typeof m !== 'object') throw new Error(`量规[${i}].presetMarks[${j}] 必须是对象`)
        if (typeof m.note !== 'string' || m.note.trim().length === 0) {
          throw new Error(`量规[${i}].presetMarks[${j}].note 必须非空`)
        }
        if (!Number.isFinite(m.points)) {
          throw new Error(`量规[${i}].presetMarks[${j}].points 必须是数字`)
        }
      }
    }
  }
}

class GradingService {
  private baseDir: string
  private tasksDir: string
  private filesDir: string
  /** 按任务串行化的写队列 */
  private writeQueues: Map<string, Promise<unknown>> = new Map()

  constructor() {
    const paths = getAppPaths()
    this.baseDir = paths.gradingDir
    this.tasksDir = path.join(this.baseDir, 'tasks')
    this.filesDir = path.join(this.baseDir, 'files')
    // 不在构造函数中创建目录,延迟到首次写入(口径同 academic-service)
  }

  private taskPath(id: string): string {
    return path.join(this.tasksDir, `${id}.json`)
  }

  private taskFilesDir(id: string): string {
    return path.join(this.filesDir, id)
  }

  private async ensureDirs(): Promise<void> {
    await fsp.mkdir(this.tasksDir, { recursive: true })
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
      files = await fsp.readdir(this.tasksDir)
    } catch {
      return []
    }
    const tasks: GradingTask[] = []
    for (const file of files) {
      if (!file.endsWith('.json')) continue
      try {
        const content = await fsp.readFile(path.join(this.tasksDir, file), 'utf-8')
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
    // batch97: 发布链直取 task.examDate 入 exams.json,入口同考试口径拒非法值
    assertExamDate(input.examDate)
    const rubric = input.rubric ?? []
    validateRubric(rubric)
    await this.ensureDirs()
    const now = new Date().toISOString()
    const task: GradingTask = {
      id: newId('grading'),
      name: input.name.trim(),
      semester: input.semester,
      classId: input.classId,
      className: input.className,
      subjectId: input.subjectId,
      examDate: input.examDate,
      status: 'draft',
      gradingMode: input.gradingMode,
      gradingStrategy: input.gradingStrategy,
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
      if (patch.rubric !== undefined) task.rubric = patch.rubric
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(id), JSON.stringify(task, null, 2))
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

  /**
   * 导入试卷扫描件: 拷贝进 files/<taskId>/,每批文件合并为一份试卷。
   * PDF(含 zip 内)经 archive-import 每页一批 —— 多学生合并 PDF 拆成
   * N 份单页卷,同一学生的续页由 identify 管线按卷面身份归组
   * (assignPaper / appendPaperPages)。归组建议由渲染层用
   * matchPaperFilesToStudents 生成,人工确认后经 assignPaper 落库。
   */
  async importPapers(
    taskId: string,
    batches: Array<{ files: Array<{ path: string; name?: string }> }>,
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    if (!Array.isArray(batches) || batches.length === 0) {
      throw new Error('导入批次不能为空')
    }
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      // review 态允许补录:批改管线重跑时只批 pending/failed,已批结果不受影响
      if (task.status !== 'draft' && task.status !== 'ready' && task.status !== 'review') {
        throw new Error(`当前状态(${task.status})不可导入试卷(草稿/就绪/待复核可补录)`)
      }
      return withTempDir(async (tmpDir) => {
        // batch106: 跨次补录批次序号接续 — 扫描既有文件逻辑名的 bN- 前缀
        // 取最大值,新导入从 max+1 起,页键不与首次导入碰撞(串卷根治)。
        let maxBatchSeq = 0
        for (const p of task.papers) {
          for (const f of p.files) {
            const m = f.name.match(/^b(\d+)-/)
            if (m) maxBatchSeq = Math.max(maxBatchSeq, Number(m[1]))
          }
        }
        const expanded = await expandImportBatches(batches, tmpDir, maxBatchSeq)
        if (task.papers.length + expanded.length > MAX_PAPERS_PER_TASK) {
          throw new Error(`超出单任务试卷上限 ${MAX_PAPERS_PER_TASK}`)
        }
        const destDir = this.taskFilesDir(taskId)
        await fsp.mkdir(destDir, { recursive: true })
        const now = new Date().toISOString()
        for (const batch of expanded) {
          if (!Array.isArray(batch?.files) || batch.files.length === 0) {
            throw new Error('每批必须包含至少一个文件')
          }
          const paper: GradingPaper = {
            id: newId('paper'),
            studentName: null,
            files: [],
            uploadedAt: now,
            status: 'unassigned',
          }
          for (const f of batch.files) {
            if (typeof f?.path !== 'string' || f.path.length === 0) {
              throw new Error('文件路径不能为空')
            }
            const ext = path.extname(f.path).toLowerCase()
            if (!ALLOWED_IMAGE_EXTS.has(ext)) {
              throw new Error(`不支持的文件类型 ${ext}(支持 jpg/png/webp/bmp/pdf/zip)`)
            }
            const stat = await fsp.stat(f.path)
            if (!stat.isFile()) throw new Error(`不是文件: ${f.path}`)
            if (stat.size > MAX_FILE_BYTES) {
              throw new Error(
                `文件超过 ${MAX_FILE_BYTES / 1024 / 1024}MB 上限: ${path.basename(f.path)}`,
              )
            }
            const original = f.name?.trim() || path.basename(f.path)
            let storedName = `${paper.id}-${safeStoredName(original)}`
            // batch51: 净化折叠空白/截断尾部可致同批同名 — 第二次 copyFile
            // 会静默覆盖第一页(两条记录指向同一物理文件)。碰撞加序号后缀。
            if (paper.files.some((pf) => pf.storedName === storedName)) {
              const nameExt = path.extname(storedName)
              const stem = storedName.slice(0, storedName.length - nameExt.length)
              let n = 2
              while (paper.files.some((pf) => pf.storedName === `${stem}-${n}${nameExt}`)) n++
              storedName = `${stem}-${n}${nameExt}`
            }
            await fsp.copyFile(f.path, path.join(destDir, storedName))
            const record: PaperFile = {
              name: original,
              storedName,
              mime: mimeFromExt(ext),
              bytes: stat.size,
            }
            paper.files.push(record)
          }
          if (paper.files.length === 0) throw new Error('每批至少一个文件')
          task.papers.push(paper)
        }
        task.updatedAt = now
        await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
        log('info', 'grading', `papers imported: ${expanded.length} batches → ${task.id}`)
        return task
      })
    })
  }

  /** 归组: 指认/改派/取消试卷归属 */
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

  /**
   * 重改失败回滚: 恢复重置前的 AI 结果/复核,不让一次模型抽风把旧结果丢掉。
   * 仅 grading/review 态可写(重改作业失败/中止路径专用)。
   */
  async applyPaperSnapshot(
    taskId: string,
    paperId: string,
    snap: {
      ai?: GradingPaper['ai']
      aiSecondary?: GradingPaper['aiSecondary']
      disputedQuestions?: GradingPaper['disputedQuestions']
      review?: GradingPaper['review']
      error?: string
      status: GradingPaper['status']
    },
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    if (!['unassigned', 'pending', 'graded', 'failed'].includes(snap.status)) {
      throw new Error(`非法试卷状态: ${String(snap.status)}`)
    }
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      if (task.status !== 'grading' && task.status !== 'review') {
        throw new Error(`任务状态 ${task.status} 不可回滚试卷`)
      }
      const paper = this.findPaper(task, paperId)
      paper.ai = snap.ai
      paper.aiSecondary = snap.aiSecondary
      paper.disputedQuestions = snap.disputedQuestions
      paper.review = snap.review
      paper.error = snap.error
      paper.status = snap.status
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  /**
   * 卷面身份识别留痕:读到什么记什么(归组成功与否都写),
   * 供复核台/试卷表回显与排查;不影响 status/studentName。
   */
  async savePaperIdentity(
    taskId: string,
    paperId: string,
    identity: PaperIdentityRecord,
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    if (!identity || typeof identity !== 'object') throw new Error('identity 必须是对象')
    for (const key of ['name', 'number'] as const) {
      if (typeof identity[key] !== 'string') throw new Error(`identity.${key} 必须是字符串`)
    }
    if (
      !Array.isArray(identity.candidates) ||
      identity.candidates.some((c) => typeof c !== 'string')
    ) {
      throw new Error('identity.candidates 必须是字符串数组')
    }
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      const paper = this.findPaper(task, paperId)
      paper.identity = {
        name: identity.name,
        number: identity.number,
        candidates: identity.candidates,
        ...(identity.matched ? { matched: identity.matched } : {}),
        readAt: identity.readAt || new Date().toISOString(),
      }
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  // ===== 套打回写(定位四点/设置) =====

  /** 校验并净化单页四点(非法返回 null) */
  private sanitizeQuad(v: unknown): PageQuad | null {
    if (v === null) return null
    if (!isRecordLike(v)) return null
    const source = v.source
    if (source !== 'corner' && source !== 'anchors' && source !== 'ai' && source !== 'manual') {
      return null
    }
    const pt = (p: unknown): { x: number; y: number } | null => {
      if (!isRecordLike(p)) return null
      const x = Number(p.x)
      const y = Number(p.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null
      return { x, y }
    }
    const tl = pt(v.tl)
    const tr = pt(v.tr)
    const br = pt(v.br)
    const bl = pt(v.bl)
    const imageWidth = Number(v.imageWidth)
    const imageHeight = Number(v.imageHeight)
    const confidence = Number(v.confidence)
    if (!tl || !tr || !br || !bl) return null
    if (!Number.isFinite(imageWidth) || imageWidth <= 0) return null
    if (!Number.isFinite(imageHeight) || imageHeight <= 0) return null
    const quad: PageQuad = {
      tl,
      tr,
      br,
      bl,
      source,
      confidence: Number.isFinite(confidence) ? Math.min(Math.max(confidence, 0), 1) : 0.5,
      imageWidth,
      imageHeight,
      ...(typeof v.detectedAt === 'string' && v.detectedAt.length > 0
        ? { detectedAt: v.detectedAt }
        : {}),
    }
    // 人工四点是最终真相,不再过几何可用性检查
    if (source !== 'manual' && !quadIsUsable(quad)) return null
    return quad
  }

  /**
   * 套打定位四点落库(页下标对齐;自动检测/人工四点共用)。
   * 单页不可用存 null(渲染层显示失败列表);整份无文件抛错。
   */
  async saveOverlayQuads(
    taskId: string,
    paperId: string,
    quads: Array<PageQuad | null>,
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    if (!Array.isArray(quads) || quads.length === 0) throw new Error('quads 必须是非空数组')
    if (quads.length > 20) throw new Error('单份试卷页数异常(>20)')
    const cleaned = quads.map((q) => this.sanitizeQuad(q))
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      const paper = this.findPaper(task, paperId)
      if (paper.files.length === 0) throw new Error('该试卷没有扫描件')
      // batch106: 长度必须与页数一致 — 3 页卷存 1 个 quad 时对齐状态
      // .some(q==null) 为 false 误判"已对齐",缺页无四角仍套打红痕错位。
      if (cleaned.length !== paper.files.length) {
        throw new Error(`四角数量(${cleaned.length})与试卷页数(${paper.files.length})不一致`)
      }
      paper.overlayQuads = cleaned
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  /** 套打设置落库(纸张规格 + 试打校准);打印属读侧操作,不限任务状态 */
  async saveOverlayPrintSettings(
    taskId: string,
    patch: OverlayPrintSettings,
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    if (patch.paperSpecId !== undefined) {
      if (!PAPER_SPECS.some((s) => s.id === patch.paperSpecId)) {
        throw new Error(`非法纸张规格: ${String(patch.paperSpecId)}`)
      }
    }
    if (patch.deviceName !== undefined) {
      if (typeof patch.deviceName !== 'string' || patch.deviceName.length > 200) {
        throw new Error('deviceName 必须是 ≤200 字符的字符串')
      }
    }
    // batch103: 校准值归一化为 number 落库 — 原 Number() 校验通过后原样
    // 存原值: 字符串数字落库后 overlay-layout `x*scale+dx` 变字符串拼接
    // 坐标污染,.toFixed 崩打印页。接受有限 number 或纯数字字符串(网关
    // JSON 可达),空串/非数字文本拒绝(Number('')=0 同型防呆)。
    let nextCalibration: OverlayPrintSettings['calibration']
    if (patch.calibration !== undefined) {
      const c = patch.calibration
      if (!isRecordLike(c)) throw new Error('calibration 必须是对象')
      const toFinite = (v: unknown): number => {
        if (typeof v === 'number') return v
        if (typeof v === 'string' && /^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(v.trim())) {
          return Number(v.trim())
        }
        return Number.NaN
      }
      const scale = toFinite(c.scalePct)
      const dx = toFinite(c.dxMm)
      const dy = toFinite(c.dyMm)
      if (!Number.isFinite(scale) || scale < 90 || scale > 110) {
        throw new Error('scalePct 必须在 90–110 之间')
      }
      if (!Number.isFinite(dx) || Math.abs(dx) > 30) throw new Error('dxMm 必须在 ±30mm 内')
      if (!Number.isFinite(dy) || Math.abs(dy) > 30) throw new Error('dyMm 必须在 ±30mm 内')
      nextCalibration = { scalePct: scale, dxMm: dx, dyMm: dy }
    }
    const nextSpecId = patch.paperSpecId
    const nextDevice = patch.deviceName
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      const current: OverlayPrintSettings = { ...(task.overlayPrint ?? {}) }
      if (nextSpecId !== undefined) current.paperSpecId = nextSpecId
      if (nextCalibration !== undefined) current.calibration = nextCalibration
      if (nextDevice !== undefined) current.deviceName = nextDevice
      task.overlayPrint = current
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  /** 教师复核落库(分数越界拒收,口径同 AI 结果) */
  async saveReview(taskId: string, paperId: string, review: TeacherReview): Promise<GradingTask> {
    assertTaskId(taskId)
    assertPaperId(paperId)
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      const paper = this.findPaper(task, paperId)
      if (!paper.ai) throw new Error('该试卷尚无 AI 结果,无需复核')
      if (task.status !== 'review' && task.status !== 'published') {
        throw new Error(`任务状态 ${task.status} 不可保存复核`)
      }
      // batch103: 评语必须是字符串 — 原只校验 score/marks,overallComment:42
      // 或 comment:{} 照存,summary-export/打印 .trim() 崩、复核台崩。
      if (review.overallComment !== undefined && typeof review.overallComment !== 'string') {
        throw new Error('复核总评语 overallComment 必须是字符串')
      }
      const fullMarkById = new Map(task.rubric.map((q) => [q.id, q.fullMark]))
      for (const [questionId, override] of Object.entries(review.questions ?? {})) {
        // batch132: 元素级守卫 — IPC 只校验容器 isRecord,questions:{q1:null}
        // 时 override.comment 对 null 取属性 TypeError,教师看到裸异常。
        if (!override || typeof override !== 'object' || Array.isArray(override)) {
          throw new Error(`复核逐题必须是对象: ${questionId}`)
        }
        if (override.comment !== undefined && typeof override.comment !== 'string') {
          throw new Error(`复核逐题评语 comment 必须是字符串: ${questionId}`)
        }
        const qdef = task.rubric.find((q) => q.id === questionId)
        const full = qdef ? fullMarkById.get(questionId) : undefined
        if (full === undefined || !qdef) throw new Error(`复核含未知题目: ${questionId}`)
        if (
          override.score !== undefined &&
          (!Number.isFinite(override.score) || override.score < 0 || override.score > full)
        ) {
          throw new Error(`复核分数越界 [0, ${full}]: ${questionId} = ${override.score}`)
        }
        if (override.marks !== undefined) {
          if (!Array.isArray(override.marks))
            throw new Error(`复核 marks 必须是数组: ${questionId}`)
          const n = qdef.presetMarks?.length ?? 0
          for (const idx of override.marks) {
            if (!Number.isInteger(idx) || idx < 0 || idx >= n) {
              throw new Error(`复核评分点下标越界: ${questionId} = ${idx}`)
            }
          }
        }
      }
      paper.review = { ...review, reviewedAt: new Date().toISOString() }
      task.updatedAt = paper.review.reviewedAt
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    })
  }

  /** 母版样卷目录(files/<taskId>/template/) */
  templateDirPath(taskId: string): string {
    assertTaskId(taskId)
    return path.join(this.taskFilesDir(taskId), 'template')
  }

  /**
   * 母版标定落库: 文件档案 + 每页四点 + 逐题作答区。
   * 深校验(quads 走 sanitizeQuad;boxes 坐标钳制 0-1 且题号须在量规内)。
   */
  async saveOverlayTemplate(
    taskId: string,
    template: {
      files: PaperFile[]
      quads?: Array<PageQuad | null>
      boxes?: Record<string, import('@shared/types').GradeAnnotationBox>
      calibratedAt?: string
    },
    /** 调用方已持任务锁(如母版标定全程)时传 true,避免非重入队列死锁 */
    opts?: { skipLock?: boolean },
  ): Promise<GradingTask> {
    assertTaskId(taskId)
    if (!Array.isArray(template.files) || template.files.length === 0) {
      throw new Error('template.files 必须是非空数组')
    }
    if (template.files.length > 20) throw new Error('样卷页数异常(>20)')
    for (const f of template.files) {
      if (
        !isRecordLike(f) ||
        typeof f.name !== 'string' ||
        typeof f.storedName !== 'string' ||
        typeof f.mime !== 'string' ||
        !Number.isFinite(Number(f.bytes))
      ) {
        throw new Error('template.files 每项需含 name/storedName/mime/bytes')
      }
      if (
        f.storedName.includes('/') ||
        f.storedName.includes('\\') ||
        f.storedName.includes('..')
      ) {
        throw new Error('非法样卷存储名')
      }
    }
    const quads = Array.isArray(template.quads)
      ? template.quads.map((q) => this.sanitizeQuad(q))
      : undefined
    let boxes: Record<string, import('@shared/types').GradeAnnotationBox> | undefined
    if (template.boxes && typeof template.boxes === 'object') {
      const task = await this.getTask(taskId)
      const known = new Set(task.rubric.map((q) => q.id))
      const clean: Record<string, import('@shared/types').GradeAnnotationBox> = {}
      for (const [qid, box] of Object.entries(template.boxes)) {
        if (!known.has(qid) || !isRecordLike(box)) continue
        const x = Number(box.x)
        const y = Number(box.y)
        const w = Number(box.w)
        const h = Number(box.h)
        const page = Number(box.page)
        if (![x, y, w, h].every(Number.isFinite)) continue
        clean[qid] = {
          page: Number.isInteger(page) && page >= 0 ? page : 0,
          x: Math.min(Math.max(x, 0), 1),
          y: Math.min(Math.max(y, 0), 1),
          w: Math.min(Math.max(w, 0.02), 1),
          h: Math.min(Math.max(h, 0.02), 1),
        }
      }
      boxes = clean
    }
    const writeTemplate = async (): Promise<GradingTask> => {
      const task = await this.getTask(taskId)
      task.overlayTemplate = {
        files: template.files,
        ...(quads ? { quads } : {}),
        ...(boxes ? { boxes } : {}),
        ...(typeof template.calibratedAt === 'string' && template.calibratedAt.length > 0
          ? { calibratedAt: template.calibratedAt }
          : {}),
      }
      task.updatedAt = new Date().toISOString()
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      return task
    }
    return opts?.skipLock ? writeTemplate() : this.withTaskLock(taskId, writeTemplate)
  }

  /** 试卷扫描件的绝对路径(预览/P3 批改读取用) */
  paperFilePath(taskId: string, storedName: string): string {
    assertTaskId(taskId)
    if (storedName.includes('/') || storedName.includes('\\') || storedName.includes('..')) {
      throw new Error('非法存储文件名')
    }
    return path.join(this.taskFilesDir(taskId), storedName)
  }

  /** 读取试卷扫描件为 base64(复核工作台经 IPC 预览;文件导入时已限 25MB) */
  async readPaperFile(
    taskId: string,
    storedName: string,
  ): Promise<{ mime: string; base64: string }> {
    const filePath = this.paperFilePath(taskId, storedName)
    const buf = await fsp.readFile(filePath)
    const mime = `image/${path.extname(storedName).toLowerCase().replace('.', '') || 'jpeg'}`
    return { mime: mime === 'image/jpg' ? 'image/jpeg' : mime, base64: buf.toString('base64') }
  }

  /**
   * 发布批改结果进学业管线(review|published → published):
   * 首次发布创建考试并回填 publishedExamId;重复发布按
   * (examId, subjectId) 幂等 upsert。返回发布份数与跳过清单。
   */
  async publishTask(
    taskId: string,
  ): Promise<{ task: GradingTask; published: number; skipped: PublishPayload['skipped'] }> {
    assertTaskId(taskId)
    return this.withTaskLock(taskId, async () => {
      const task = await this.getTask(taskId)
      if (task.status !== 'review' && task.status !== 'published') {
        throw new Error(`任务状态 ${task.status} 不可发布(需先完成批改进入复核)`)
      }
      // batch105: 溯源 note 首次发布锚定 — published 态可改名,按当前
      // task.name 现算 note 会让改名后重发布对账失配,旧生成绩永久残留。
      const taskNote = task.publishedNote ?? `AI批改·${task.name}`
      const payload = buildPublishPayload(task, taskNote)
      if (payload.records.length === 0) {
        const reasons = payload.skipped.map((s) => s.reason).join('、')
        throw new Error(`没有可发布的成绩(${reasons})`)
      }
      // 首次发布创建考试;重复发布沿用同一考试(幂等 upsert)
      let examId = task.publishedExamId
      if (!examId) {
        const exam = await academicService.createExam(payload.examInput)
        examId = exam.id
        // 立即落盘回填的考试 id: 后续写成绩/终态写盘失败时,教师重试发布走
        // examId 复用分支,成绩按 (examId, subjectId) 幂等 upsert 覆盖残分,
        // 不再 createExam 生成同名新考试。中间态为「status 仍 review 但
        // publishedExamId 已有值」——复用分支只判 !examId,无冲突。
        task.publishedExamId = examId
        task.updatedAt = new Date().toISOString()
        await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      }
      // batch74: 重发布对账 — upsert 只覆盖不删除,改派/删卷后旧生成绩会
      // 永久残留(幽灵成绩污染学业页/排名/周报)。清理"本任务溯源(note)且
      // 不在本次载荷学生集"的旧记录。
      // batch84: 删除按 note 过滤 — 原 some(note) 判定却整考试全删,
      // 教师同考试手工录入(upsert 后无 note)被连带删除。
      const currentStudents = new Set(payload.records.map((r) => r.studentName))
      const existing = await academicService.getExamGrades(examId)
      for (const [studentName, grades] of Object.entries(existing)) {
        if (currentStudents.has(studentName)) continue
        if (grades.some((g) => g.note === taskNote)) {
          await academicService.removeGrades(studentName, examId, { note: taskNote })
        }
      }
      await academicService.batchSetGrades(payload.records.map((r) => ({ ...r, examId })))
      task.status = 'published'
      task.publishedExamId = examId
      task.publishedNote = taskNote
      task.publishedAt = new Date().toISOString()
      task.updatedAt = task.publishedAt
      await atomicWrite(this.taskPath(taskId), JSON.stringify(task, null, 2))
      log(
        'info',
        'grading',
        `task published: ${taskId} → exam ${examId} (${payload.records.length} records, skipped ${payload.skipped.length})`,
      )
      return { task, published: payload.records.length, skipped: payload.skipped }
    })
  }

  private findPaper(task: GradingTask, paperId: string): GradingPaper {
    const paper = task.papers.find((p) => p.id === paperId)
    if (!paper) throw new Error(`试卷不存在: ${paperId}`)
    return paper
  }
}

export const gradingService = new GradingService()
