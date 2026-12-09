// =============================================================
// Grading handlers — AI 批改任务 CRUD/试卷导入/归组/复核/批改执行
// 入参做轻量类型检查,深校验(状态机/量规/越界)在 grading-service。
// grading:run 为异步作业: 启动即返回,进度经 IPC_GRADING_PROGRESS 推送。
// =============================================================

import type { GradingPrintOptions } from '@shared/api/grading'
import type { PageQuad } from '@shared/grading-geometry'
import {
  GRADING_STRATEGIES,
  isPrintDuplexMode,
  isPrintOrder,
  type StudentCandidate,
} from '@shared/grading-helpers'
import * as IPC from '@shared/ipc-channels'
import type {
  GradingStrategy,
  GradingTaskStatus,
  OverlayPrintSettings,
  RubricQuestion,
  TeacherReview,
} from '@shared/types'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { runGradingAutopilot } from '../services/grading/autopilot'
import { abortGrading, regradePapers, startGrading } from '../services/grading/grading-pipeline'
import { gradingService } from '../services/grading/grading-service'
import { identifyUnassignedPapers } from '../services/grading/identify-papers'
import { detectQuadsForTask } from '../services/grading/page-quad-detect'
import { extractRubricFromSamples } from '../services/grading/rubric-extract'
import { refineRubricStandards } from '../services/grading/rubric-refine'
import { calibrateOverlayTemplate } from '../services/grading/template-calibrate'
import { printService } from '../services/print-service'
import { resolveUploadedFile } from '../services/webui/file-plane'
import { invalidateOnExamsWrite, invalidateOnGradesWrite } from './academic/cache'
import { getWebUploadsDir, handleIpc, isWebUiInvokeEvent, isWebUiNativeDeniedEvent } from './handle'

/** 普通对象才算「是对象」——数组也是 typeof 'object',不排掉的话「patch 必须是对象」拦不住数组 */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function ownerOf(event: IpcMainInvokeEvent): string {
  const clientId = (event as IpcMainInvokeEvent & { clientId?: string }).clientId
  return typeof clientId === 'string' ? clientId : 'local'
}

interface GradingFileRef {
  path: string
  name?: string
}

/**
 * Web uploads are opaque fileIds owned by the current connection. Desktop keeps
 * the existing dialog path contract; Web callers can never smuggle a host path.
 *
 * 唯一的例外(allowHostPath): 桌面主窗口 —— 它也走 Web 桥, 但持有 native-device 能力 ——
 * 经系统「选文件夹」框选出的文件夹是主机路径。只有这种调用方、只有明确打开这个开关的
 * 那一处(一键全包的学生作业)收; 远程面(手机 / 局域网浏览器)照旧一个路径都带不进来。
 */
async function resolveFileRefs(
  event: IpcMainInvokeEvent,
  refs: unknown,
  opts?: { allowHostPath?: boolean },
): Promise<GradingFileRef[]> {
  if (!Array.isArray(refs)) throw new Error('files/paths 必须是数组')
  const web = isWebUiInvokeEvent(event)
  const hostPathAllowed = web && opts?.allowHostPath === true && !isWebUiNativeDeniedEvent(event)
  type Slot = { ref: GradingFileRef } | { fileId: string; name?: string }
  // 形状先查完、再解析上传: 有一项不合规矩整单拒绝, 不白跑前面的解析
  const slots: Slot[] = refs.map((ref): Slot => {
    if (web) {
      if (
        hostPathAllowed &&
        isRecord(ref) &&
        typeof ref.path === 'string' &&
        ref.path.length > 0 &&
        !('fileId' in ref)
      ) {
        return {
          ref: { path: ref.path, name: typeof ref.name === 'string' ? ref.name : undefined },
        }
      }
      if (!isRecord(ref) || typeof ref.fileId !== 'string' || ref.fileId.length === 0) {
        throw new Error('Web 上传文件必须提供非空 fileId')
      }
      if ('path' in ref) throw new Error('Web 上传文件不能提供主机路径')
      return { fileId: ref.fileId, name: typeof ref.name === 'string' ? ref.name : undefined }
    }
    if (typeof ref === 'string' && ref.length > 0) return { ref: { path: ref } }
    if (isRecord(ref) && typeof ref.path === 'string' && ref.path.length > 0) {
      return { ref: { path: ref.path, name: typeof ref.name === 'string' ? ref.name : undefined } }
    }
    throw new Error('文件引用必须是路径或 fileId')
  })
  const clientId = (event as IpcMainInvokeEvent & { clientId?: string }).clientId
  const out: GradingFileRef[] = []
  for (const slot of slots) {
    if ('ref' in slot) {
      out.push(slot.ref)
      continue
    }
    if (!clientId) throw new Error('Web 上传文件缺少连接归属')
    const resolved = await resolveUploadedFile(slot.fileId, {
      ownerClientId: clientId,
      uploadsDir: getWebUploadsDir(event),
    })
    out.push({ path: resolved.path, name: slot.name ?? resolved.name })
  }
  return out
}

function parsePrintOptions(value: unknown): GradingPrintOptions {
  const o = isRecord(value) ? value : {}
  if (o.order !== undefined && !isPrintOrder(o.order)) {
    throw new Error('非法 order(合法值 name-asc|name-desc|upload-asc)')
  }
  if (o.duplexMode !== undefined && !isPrintDuplexMode(o.duplexMode)) {
    throw new Error('非法 duplexMode(合法值 simplex|shortEdge|longEdge)')
  }
  if (o.mode !== undefined && !['paper', 'report', 'overlay'].includes(String(o.mode))) {
    throw new Error('非法 mode(合法值 paper|report|overlay)')
  }
  return {
    deviceName: typeof o.deviceName === 'string' && o.deviceName ? o.deviceName : undefined,
    paperSpecId: typeof o.paperSpecId === 'string' ? o.paperSpecId : undefined,
    order: isPrintOrder(o.order) ? o.order : undefined,
    duplexMode: isPrintDuplexMode(o.duplexMode) ? o.duplexMode : undefined,
    mode: o.mode as GradingPrintOptions['mode'],
    fileName: typeof o.fileName === 'string' ? o.fileName : undefined,
    paperIds: Array.isArray(o.paperIds) ? (o.paperIds as string[]) : undefined,
  }
}

function parseRoster(v: unknown): StudentCandidate[] {
  if (!Array.isArray(v)) return []
  const out: StudentCandidate[] = []
  for (const item of v) {
    if (!isRecord(item) || typeof item.name !== 'string' || item.name.trim().length === 0) continue
    const aliases = Array.isArray(item.aliases)
      ? item.aliases.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      : undefined
    out.push({ name: item.name.trim(), aliases })
  }
  return out
}

/** 导出作业汇总时给的班级名单(「未交」只能从名单算出来): 非数组当作没给;去空白、去重、限长 */
function parseRosterNames(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const name of v.slice(0, 2000)) {
    if (typeof name !== 'string') continue
    const trimmed = name.trim()
    if (trimmed.length === 0 || trimmed.length > 100 || out.includes(trimmed)) continue
    out.push(trimmed)
  }
  return out
}

export function registerGradingHandlers(win: BrowserWindow): void {
  handleIpc(IPC.IPC_GRADING_LIST, async () => ({
    success: true,
    data: await gradingService.listTasks(),
  }))

  handleIpc(IPC.IPC_GRADING_GET, async (_e, taskId: string) => {
    if (typeof taskId !== 'string' || taskId.length === 0)
      throw new Error('taskId 必须是非空字符串')
    return { success: true, data: await gradingService.getTask(taskId) }
  })

  handleIpc(IPC.IPC_GRADING_CREATE, async (_e, input: unknown) => {
    if (!isRecord(input)) throw new Error('input 必须是对象')
    return { success: true, data: await gradingService.createTask(input as never) }
  })

  handleIpc(IPC.IPC_GRADING_UPDATE, async (_e, taskId: string, patch: unknown) => {
    if (typeof taskId !== 'string' || taskId.length === 0)
      throw new Error('taskId 必须是非空字符串')
    if (!isRecord(patch)) throw new Error('patch 必须是对象')
    return { success: true, data: await gradingService.updateTask(taskId, patch as never) }
  })

  handleIpc(IPC.IPC_GRADING_DELETE, async (_e, taskId: string) => {
    if (typeof taskId !== 'string' || taskId.length === 0)
      throw new Error('taskId 必须是非空字符串')
    await gradingService.deleteTask(taskId)
    return { success: true }
  })

  handleIpc(IPC.IPC_GRADING_IMPORT_PAPERS, async (e, taskId: string, batches: unknown) => {
    if (typeof taskId !== 'string' || taskId.length === 0)
      throw new Error('taskId 必须是非空字符串')
    if (!Array.isArray(batches)) throw new Error('batches 必须是数组')
    const resolvedBatches = []
    for (const batch of batches) {
      if (!isRecord(batch)) throw new Error('每个导入批次必须是对象')
      resolvedBatches.push({ files: await resolveFileRefs(e, batch.files) })
    }
    return {
      success: true,
      data: await gradingService.importPapers(taskId, resolvedBatches as never),
    }
  })

  handleIpc(
    IPC.IPC_GRADING_ASSIGN_PAPER,
    async (_e, taskId: string, paperId: string, studentName: string | null) => {
      if (typeof taskId !== 'string' || typeof paperId !== 'string') {
        throw new Error('taskId/paperId 必须是字符串')
      }
      if (studentName !== null && typeof studentName !== 'string') {
        throw new Error('studentName 必须是字符串或 null')
      }
      return {
        success: true,
        data: await gradingService.assignPaper(taskId, paperId, studentName),
      }
    },
  )

  handleIpc(IPC.IPC_GRADING_REMOVE_PAPER, async (_e, taskId: string, paperId: string) => {
    if (typeof taskId !== 'string' || typeof paperId !== 'string') {
      throw new Error('taskId/paperId 必须是字符串')
    }
    return { success: true, data: await gradingService.removePaper(taskId, paperId) }
  })

  // 多页归组人工合并: source 卷页面并入 anchor 卷(appendPaperPages 拒绝已批改卷)
  handleIpc(
    IPC.IPC_GRADING_MERGE_PAPERS,
    async (_e, taskId: string, anchorId: string, sourceId: string) => {
      if (
        typeof taskId !== 'string' ||
        typeof anchorId !== 'string' ||
        typeof sourceId !== 'string'
      ) {
        throw new Error('taskId/anchorId/sourceId 必须是字符串')
      }
      return {
        success: true,
        data: await gradingService.appendPaperPages(taskId, anchorId, sourceId),
      }
    },
  )

  handleIpc(
    IPC.IPC_GRADING_SAVE_REVIEW,
    async (_e, taskId: string, paperId: string, review: TeacherReview) => {
      if (typeof taskId !== 'string' || typeof paperId !== 'string') {
        throw new Error('taskId/paperId 必须是字符串')
      }
      if (!isRecord(review) || !isRecord(review.questions)) {
        throw new Error('review.questions 必须是对象')
      }
      return { success: true, data: await gradingService.saveReview(taskId, paperId, review) }
    },
  )

  handleIpc(IPC.IPC_GRADING_SET_STATUS, async (_e, taskId: string, status: GradingTaskStatus) => {
    if (typeof taskId !== 'string' || taskId.length === 0)
      throw new Error('taskId 必须是非空字符串')
    const allowed: GradingTaskStatus[] = ['draft', 'ready', 'grading', 'review', 'published']
    if (!allowed.includes(status)) throw new Error(`非法状态: ${String(status)}`)
    return { success: true, data: await gradingService.setStatus(taskId, status) }
  })

  // 启动 AI 批改(异步作业: 校验同步完成即返回,进度经 grading:progress)
  handleIpc(IPC.IPC_GRADING_RUN, async (_e, taskId: string, roster?: unknown) => {
    if (typeof taskId !== 'string' || taskId.length === 0)
      throw new Error('taskId 必须是非空字符串')
    await startGrading(taskId, win, parseRoster(roster))
    return { success: true }
  })

  // 一键全包(ADR 0021): 建任务 → 评分标准 → 导入 → 认人 → 开批。
  // 输入有问题在这里或编排里抛错(统一失败信封,不建任务); 建好任务之后某一步没走完不抛错,
  // 回执 data.ok=false 并带 taskId —— 页面直接打开这个任务。
  handleIpc(IPC.IPC_GRADING_AUTOPILOT, async (e, input: unknown) => {
    if (!isRecord(input)) throw new Error('input 必须是对象')
    if (typeof input.name !== 'string' || input.name.trim().length === 0) {
      throw new Error('任务名不能为空')
    }
    if (!Array.isArray(input.homeworkRefs) || input.homeworkRefs.length === 0) {
      throw new Error('请选择学生作业')
    }
    if (input.sampleRefs !== undefined && !Array.isArray(input.sampleRefs)) {
      throw new Error('原卷必须是数组')
    }
    if (input.kind !== 'exam' && input.kind !== 'homework') {
      throw new Error('任务类型必须是考试卷或日常作业')
    }
    const strategy = input.gradingStrategy
    if (
      strategy !== undefined &&
      (typeof strategy !== 'string' || !(GRADING_STRATEGIES as string[]).includes(strategy))
    ) {
      throw new Error(`非法批改模式: ${String(strategy)}`)
    }
    const homeworkBrief =
      input.kind === 'homework' && typeof input.homeworkBrief === 'string'
        ? input.homeworkBrief.trim() || undefined
        : undefined
    // 原卷是逐个选的文件, 只认上传的 fileId; 学生作业可以是一个文件夹(电脑上经系统的选文件夹框)
    const samples = input.sampleRefs ? await resolveFileRefs(e, input.sampleRefs) : []
    const homework = await resolveFileRefs(e, input.homeworkRefs, { allowHostPath: true })
    const result = await runGradingAutopilot(
      {
        name: input.name,
        kind: input.kind,
        homeworkBrief,
        samplePaths: samples.map((file) => file.path),
        homeworkPaths: homework.map((file) => file.path),
        className: typeof input.className === 'string' ? input.className : undefined,
        gradingStrategy: strategy as GradingStrategy | undefined,
        // 只有页面明确说「已经在页面上确认过」才算数; 其余一律走教师确认框
        extremeConfirmed: input.extremeConfirmed === true,
      },
      undefined,
      win,
    )
    return { success: true, data: result }
  })

  // 重改指定试卷(异步作业: 覆盖上次 AI 结果与复核,进度经 grading:progress)
  handleIpc(IPC.IPC_GRADING_REGRADE, async (_e, taskId: string, paperIds: unknown) => {
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new Error('taskId 必须是非空字符串')
    }
    if (
      !Array.isArray(paperIds) ||
      paperIds.length === 0 ||
      paperIds.length > 200 ||
      paperIds.some((p) => typeof p !== 'string' || p.length === 0)
    ) {
      throw new Error('paperIds 必须是 1~200 个非空字符串')
    }
    await regradePapers(taskId, paperIds as string[], win)
    return { success: true }
  })

  // 中止批改(已完成的结果保留,可续批)
  handleIpc(IPC.IPC_GRADING_ABORT, async (_e, taskId: string) => {
    if (typeof taskId !== 'string' || taskId.length === 0)
      throw new Error('taskId 必须是非空字符串')
    return { success: true, data: abortGrading(taskId) }
  })

  // Task-scoped business read: the name must belong to this task, not merely be
  // a safe basename. WebUI uses the same handler without native-device access.
  handleIpc(IPC.IPC_GRADING_READ_FILE, async (_e, taskId: string, storedName: string) => {
    if (typeof taskId !== 'string' || typeof storedName !== 'string') {
      throw new Error('taskId/storedName 必须是字符串')
    }
    const task = await gradingService.getTask(taskId)
    const owned =
      task.papers.some((paper) => paper.files.some((file) => file.storedName === storedName)) ||
      (task.overlayTemplate?.files ?? []).some((file) => file.storedName === storedName)
    if (!owned) throw new Error('文件不属于该批改任务')
    return { success: true, data: await gradingService.readPaperFile(taskId, storedName) }
  })

  // 发布批改结果进学业管线(成功后失效学业缓存,Agent/页面即时可见)
  handleIpc(IPC.IPC_GRADING_PUBLISH, async (_e, taskId: string) => {
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new Error('taskId 必须是非空字符串')
    }
    const task = await gradingService.getTask(taskId)
    const result = await gradingService.publishTask(taskId)
    invalidateOnExamsWrite()
    invalidateOnGradesWrite(task.papers.map((p) => p.studentName ?? '').filter((n) => n.length > 0))
    return { success: true, data: result }
  })

  // 样卷识别→量规草稿(轻校验路径;扩展名/大小/存在性在 rubric-extract 深校验)
  handleIpc(IPC.IPC_GRADING_EXTRACT_RUBRIC, async (e, refs: unknown) => {
    if (
      !Array.isArray(refs) ||
      refs.length === 0 ||
      refs.length > 8 ||
      refs.some((p) => typeof p !== 'string' && !isRecord(p))
    ) {
      throw new Error('refs 必须是 1~8 个文件引用')
    }
    const files = await resolveFileRefs(e, refs)
    return { success: true, data: await extractRubricFromSamples(files.map((file) => file.path)) }
  })

  // 评分标准自动细化: 量规草稿→逐题扣分点(轻校验;结构清洗在 rubric-refine)
  handleIpc(IPC.IPC_GRADING_REFINE_RUBRIC, async (_e, questions: unknown) => {
    if (!Array.isArray(questions) || questions.length === 0) {
      throw new Error('questions 必须是非空数组')
    }
    for (const q of questions) {
      // 防呆: fullMark 必须正数 — 0/负数/null 经 Number() 都是"有限数",
      // 放行会让 rubric-refine 产 0 分题或正"扣分点",白耗模型调用。
      // batch106: 类型守卫 — Number(true)=1/Number([10])=10 透传,
      // 扣分点被 Math.min 全钳成 -1。只认 number 或纯数字字符串。
      if (!isRecord(q)) throw new Error('questions 每项需含 id/title/fullMark(正数)')
      const rawFullMark = q.fullMark
      const validType =
        typeof rawFullMark === 'number' ||
        (typeof rawFullMark === 'string' && /^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(rawFullMark.trim()))
      const fullMark = Number(rawFullMark)
      if (
        !validType ||
        typeof q.id !== 'string' ||
        typeof q.title !== 'string' ||
        !Number.isFinite(fullMark) ||
        fullMark <= 0
      ) {
        throw new Error('questions 每项需含 id/title/fullMark(正数)')
      }
    }
    return {
      success: true,
      data: await refineRubricStandards(questions as RubricQuestion[]),
    }
  })

  // 日常作业换标准重批(轻校验;结构、任务类型与状态在 grading-service.replaceHomeworkRubric 深校验)
  handleIpc(IPC.IPC_GRADING_REPLACE_RUBRIC, async (_e, taskId: string, rubric: unknown) => {
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new Error('taskId 必须是非空字符串')
    }
    if (!Array.isArray(rubric)) throw new Error('rubric 必须是数组')
    return {
      success: true,
      data: await gradingService.replaceHomeworkRubric(taskId, rubric as RubricQuestion[]),
    }
  })

  handleIpc(IPC.IPC_GRADING_IDENTIFY_PAPERS, async (_e, taskId: string, roster: unknown) => {
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new Error('taskId 必须是非空字符串')
    }
    const parsed = parseRoster(roster)
    if (parsed.length === 0) throw new Error('学生名单不能为空')
    return { success: true, data: await identifyUnassignedPapers(taskId, parsed) }
  })

  // ===== 套打回写 =====

  // 全任务定位四点检测(CV→AI 自动链;useAiFallback=false 只跑本地 CV)
  handleIpc(IPC.IPC_GRADING_DETECT_QUADS, async (_e, taskId: string, opts?: unknown) => {
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new Error('taskId 必须是非空字符串')
    }
    const useAiFallback = !(isRecord(opts) && opts.useAiFallback === false)
    const results = await detectQuadsForTask(taskId, { useAiFallback })
    const task = await gradingService.getTask(taskId)
    return { success: true, data: { task, results } }
  })

  // 保存单份试卷四点(人工四点校正)
  handleIpc(
    IPC.IPC_GRADING_SAVE_QUADS,
    async (_e, taskId: string, paperId: string, quads: unknown) => {
      if (typeof taskId !== 'string' || typeof paperId !== 'string') {
        throw new Error('taskId/paperId 必须是字符串')
      }
      if (!Array.isArray(quads) || quads.length === 0) throw new Error('quads 必须是非空数组')
      return {
        success: true,
        data: await gradingService.saveOverlayQuads(
          taskId,
          paperId,
          quads as Array<PageQuad | null>,
        ),
      }
    },
  )

  // 保存套打设置(纸张规格/试打校准)
  handleIpc(
    IPC.IPC_GRADING_SAVE_OVERLAY_PRINT,
    async (_e, taskId: string, patch: OverlayPrintSettings) => {
      if (typeof taskId !== 'string' || taskId.length === 0) {
        throw new Error('taskId 必须是非空字符串')
      }
      if (!isRecord(patch)) throw new Error('patch 必须是对象')
      return {
        success: true,
        data: await gradingService.saveOverlayPrintSettings(taskId, patch as never),
      }
    },
  )

  // 母版标定: 样卷留档 + AI 模板逐题定位(视觉模型)
  handleIpc(IPC.IPC_GRADING_CALIBRATE_TEMPLATE, async (e, taskId: string, refs: unknown) => {
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new Error('taskId 必须是非空字符串')
    }
    if (
      !Array.isArray(refs) ||
      refs.length === 0 ||
      refs.length > 8 ||
      refs.some((p) => typeof p !== 'string' && !isRecord(p))
    ) {
      throw new Error('refs 必须是 1~8 个文件引用')
    }
    const files = await resolveFileRefs(e, refs)
    const result = await calibrateOverlayTemplate(
      taskId,
      files.map((file) => file.path),
    )
    const task = await gradingService.getTask(taskId)
    return { success: true, data: { task, result } }
  })

  // Exact-size overlay printing runs in an isolated hidden task window. The
  // main window is never printed; ordinary preview printing stays window.print().
  handleIpc(IPC.IPC_GRADING_OVERLAY_SILENT_PRINT, async (_e, taskId: string, opts: unknown) => {
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new Error('taskId 必须是非空字符串')
    }
    const result = await printService.printOverlay(taskId, parsePrintOptions(opts))
    return { success: true, data: result }
  })

  // Host export task + one-time controlled download ticket. No renderer path.
  handleIpc(IPC.IPC_GRADING_EXPORT_SUMMARY_CSV, async (e, taskId: string, opts: unknown) => {
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new Error('taskId 必须是非空字符串')
    }
    const o = isRecord(opts) ? opts : {}
    if ('filePath' in o) throw new Error('不支持主机路径；请使用受控下载任务')
    const fileName = typeof o.fileName === 'string' ? o.fileName : undefined
    return {
      success: true,
      data: await printService.exportSummaryCsv(
        taskId,
        fileName,
        ownerOf(e),
        parseRosterNames(o.rosterNames),
      ),
    }
  })

  // Host PDF task uses the trusted serializer and a hidden window, then returns
  // an opaque download ticket. The gateway must stream and release that ticket.
  handleIpc(IPC.IPC_GRADING_EXPORT_ANNOTATED_PDF, async (e, taskId: string, opts: unknown) => {
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new Error('taskId 必须是非空字符串')
    }
    if (!isRecord(opts)) throw new Error('opts 必须是对象')
    const o = opts
    if ('filePath' in o) throw new Error('不支持主机路径；请使用受控下载任务')
    const options = parsePrintOptions(o)
    return { success: true, data: await printService.exportPdf(taskId, options, ownerOf(e)) }
  })
}
