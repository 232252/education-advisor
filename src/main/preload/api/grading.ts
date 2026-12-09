// =============================================================
// Preload API — AI 批改 (Grading) 域
// =============================================================

import type {
  GradingAPI,
  GradingAutopilotRequest,
  GradingFileRef,
  GradingPrintOptions,
  GradingRosterEntry,
} from '@shared/api/grading'
import * as IPC from '@shared/ipc-channels'
import { ipcInvoke } from '@shared/ipc-runtime'
import type { GradingTaskStatus, RubricQuestion, TeacherReview } from '@shared/types'
import { subscribe } from './subscribe'

export const gradingApi: GradingAPI = {
  // [r] 任务列表
  listTasks: () => ipcInvoke(IPC.IPC_GRADING_LIST),
  // [r] 单个任务
  getTask: (taskId: string) => ipcInvoke(IPC.IPC_GRADING_GET, taskId),
  // [w] 新建任务
  createTask: (input: unknown) =>
    ipcInvoke(IPC.IPC_GRADING_CREATE, { idempotencyKey: crypto.randomUUID() }, input),
  // [w] 更新任务
  updateTask: (taskId: string, patch: unknown) => ipcInvoke(IPC.IPC_GRADING_UPDATE, taskId, patch),
  // [c] 删除任务 — UI 二次确认
  deleteTask: (taskId: string) => ipcInvoke(IPC.IPC_GRADING_DELETE, taskId),
  // [w] 导入试卷
  importPapers: (taskId: string, batches) =>
    ipcInvoke(
      IPC.IPC_GRADING_IMPORT_PAPERS,
      { idempotencyKey: crypto.randomUUID() },
      taskId,
      batches,
    ),
  // [w] 归组指派
  assignPaper: (taskId: string, paperId: string, studentName: string | null) =>
    ipcInvoke(IPC.IPC_GRADING_ASSIGN_PAPER, taskId, paperId, studentName),
  // [w] 移除试卷
  removePaper: (taskId: string, paperId: string) =>
    ipcInvoke(IPC.IPC_GRADING_REMOVE_PAPER, taskId, paperId),
  // [w] 多页归组人工合并(source 页面并入 anchor)
  mergePapers: (taskId: string, anchorId: string, sourceId: string) =>
    ipcInvoke(IPC.IPC_GRADING_MERGE_PAPERS, taskId, anchorId, sourceId),
  // [w] 保存复核
  saveReview: (taskId: string, paperId: string, review: TeacherReview) =>
    ipcInvoke(
      IPC.IPC_GRADING_SAVE_REVIEW,
      { idempotencyKey: crypto.randomUUID() },
      taskId,
      paperId,
      review,
    ),
  // [w] 状态迁移
  setStatus: (taskId: string, status: GradingTaskStatus) =>
    ipcInvoke(IPC.IPC_GRADING_SET_STATUS, taskId, status),
  // [w] 启动 AI 批改(异步作业,进度经 onProgress)
  run: (taskId: string, roster?: GradingRosterEntry[]) =>
    ipcInvoke(IPC.IPC_GRADING_RUN, taskId, roster),
  // [w] 重改指定试卷(覆盖上次 AI 结果与复核)
  regrade: (taskId: string, paperIds: string[]) =>
    ipcInvoke(IPC.IPC_GRADING_REGRADE, taskId, paperIds),
  // [w] 中止批改
  abort: (taskId: string) => ipcInvoke(IPC.IPC_GRADING_ABORT, taskId),
  // [event] 批改进度
  onProgress: (callback: (data: import('@shared/types').GradingProgressEvent) => void) =>
    subscribe(IPC.IPC_GRADING_PROGRESS, callback),
  // [event] 批完汇报(收尾、定下任务状态、决定发不发布之后才发)
  onCompleted: (callback: (data: import('@shared/types').GradingCompletedEvent) => void) =>
    subscribe(IPC.IPC_GRADING_COMPLETED, callback),
  // [w] 一键全包(建任务 → 评分标准 → 导入 → 认人 → 开批;回执 ok=false 表示建好任务后某一步没走完)
  autopilot: (input: GradingAutopilotRequest) =>
    ipcInvoke(IPC.IPC_GRADING_AUTOPILOT, { idempotencyKey: crypto.randomUUID() }, input),
  // [r] 读取试卷扫描件(base64 预览)
  readPaperFile: (taskId: string, storedName: string) =>
    ipcInvoke(IPC.IPC_GRADING_READ_FILE, taskId, storedName),
  // [w] 发布批改结果进学业管线
  publish: (taskId: string) =>
    ipcInvoke(IPC.IPC_GRADING_PUBLISH, { idempotencyKey: crypto.randomUUID() }, taskId),
  // [w] 样卷识别→量规草稿(视觉模型,无状态)
  extractRubric: (refs: GradingFileRef[]) => ipcInvoke(IPC.IPC_GRADING_EXTRACT_RUBRIC, refs),
  // [w] 评分标准自动细化: 参考答案→逐题扣分点(纯文本模型,无状态)
  refineRubric: (questions) => ipcInvoke(IPC.IPC_GRADING_REFINE_RUBRIC, questions),
  // [w] 日常作业换标准重批(清掉已有批改结果与复核,任务回到就绪;考试卷拒绝)
  replaceRubric: (taskId: string, rubric: RubricQuestion[]) =>
    ipcInvoke(
      IPC.IPC_GRADING_REPLACE_RUBRIC,
      { idempotencyKey: crypto.randomUUID() },
      taskId,
      rubric,
    ),
  // [w] 从卷面手写姓名/编号识别归属(视觉模型;唯一命中才自动指派)
  identifyPapers: (taskId, roster) => ipcInvoke(IPC.IPC_GRADING_IDENTIFY_PAPERS, taskId, roster),
  // [w] 套打回写: 全任务定位四点检测(CV→AI 自动链)
  detectQuads: (taskId, opts) => ipcInvoke(IPC.IPC_GRADING_DETECT_QUADS, taskId, opts),
  // [w] 套打回写: 保存单份试卷四点(人工四点校正)
  saveQuads: (taskId, paperId, quads) =>
    ipcInvoke(IPC.IPC_GRADING_SAVE_QUADS, taskId, paperId, quads),
  // [w] 套打回写: 保存纸张规格与试打校准
  saveOverlayPrint: (taskId, patch) => ipcInvoke(IPC.IPC_GRADING_SAVE_OVERLAY_PRINT, taskId, patch),
  // [w] 套打回写: 静默连打
  overlaySilentPrint: (taskId, opts) =>
    ipcInvoke(IPC.IPC_GRADING_OVERLAY_SILENT_PRINT, taskId, opts),
  // [w] 套打回写: 母版标定
  calibrateOverlayTemplate: (taskId, refs) =>
    ipcInvoke(IPC.IPC_GRADING_CALIBRATE_TEMPLATE, taskId, refs),
  // [w] 成绩汇总 CSV Host 导出任务(一次性受控下载 ticket;日常作业传名单才报未交)
  exportSummaryCsv: (taskId: string, opts?: { fileName?: string; rosterNames?: string[] }) =>
    ipcInvoke(IPC.IPC_GRADING_EXPORT_SUMMARY_CSV, taskId, opts),
  // [w] 逐页批注 PDF Host 任务(隐藏窗口 + 精确纸型)
  exportAnnotatedPdf: (taskId: string, opts: GradingPrintOptions) =>
    ipcInvoke(IPC.IPC_GRADING_EXPORT_ANNOTATED_PDF, taskId, opts),
}
