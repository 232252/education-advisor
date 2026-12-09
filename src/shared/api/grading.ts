// =============================================================
// 批改域 API 类型(单一来源: preload 实现按此注解)
// =============================================================

import type { PageQuad } from '@shared/grading-geometry'
import type {
  GradingCompletedEvent,
  GradingProgressEvent,
  GradingStrategy,
  GradingTask,
  GradingTaskKind,
  GradingTaskStatus,
  OverlayPrintSettings,
  PresetMark,
  PrintDuplexMode,
  PrintOrder,
  RubricQuestion,
  TeacherReview,
} from '@shared/types'

/** 批改域统一结果信封 */
export interface GradingResult<T> {
  success: boolean
  error?: string
  data?: T
}

/** Desktop dialog path or Web opaque uploaded-file reference. */
export type GradingFileRef =
  | string
  | { path: string; name?: string }
  | { fileId: string; name?: string }

export interface ImportPaperBatch {
  /** Web 只传 fileId；桌面传对话框路径。handler 按调用 surface 分流。 */
  files: GradingFileRef[]
}

export interface GradingPrintOptions {
  deviceName?: string
  paperSpecId?: string
  order?: PrintOrder
  duplexMode?: PrintDuplexMode
  mode?: 'paper' | 'report' | 'overlay'
  /** 仅文件名，不是主机路径；主进程负责清理与落盘。 */
  fileName?: string
  paperIds?: string[]
}

/** Opaque one-time Host download task; filePath is deliberately absent. */
export interface GradingDownloadTask {
  downloadId: string
  fileName: string
  mimeType: string
  bytes: number
  expiresAt: string
  /** Gateway controlled endpoint; ticket is consumed and file removed after streaming. */
  url: string
}

/** 卷面识别用的学生名单(姓名 + 学号/编号别名) */
export interface GradingRosterEntry {
  name: string
  aliases?: string[]
}

export interface IdentifyPapersResult {
  assigned: number
  unresolved: number
  /** 卷面身份识别后并入已有试卷的份数(同名多页) */
  merged: number
  /** 续页兜底并入的份数(姓名只写在首页,空身份续页按连续页号链式并入) */
  continuationMerged: number
  /** 重复提交的学生名清单(同学生多份,需人工取舍;缺失按 [] 兜底) */
  duplicates: string[]
}

/** 样卷识别抽出的量规题草稿(IPC 契约层类型,非持久化任务模型,不进 types/grading.ts) */
export interface ExtractedRubricQuestion {
  title: string
  /** 题类: 客观(选择/判断/填空)只标符号/得分,主观(简答/计算/作文)加页边批注 */
  type?: 'objective' | 'subjective'
  fullMark: number
  /** 照录答案页原文;AI 自答草稿尾部带「AI 草稿」尾注供教师核对 */
  referenceAnswer?: string
}

/** 评分标准细化结果: 每题一组扣分点(只有可细化的题出现;教师校对后随量规保存) */
export interface RefinedRubricMarks {
  id: string
  presetMarks: PresetMark[]
}

/** 套打四点检测单页结果 */
export interface OverlayQuadPageResult {
  page: number
  ok: boolean
  source?: PageQuad['source']
  confidence?: number
  error?: string
}

/** 套打四点检测结果(单份试卷) */
export interface OverlayQuadDetectResult {
  paperId: string
  studentName: string | null
  pages: OverlayQuadPageResult[]
}

/**
 * 一键全包的入参(页面 → 主进程,ADR 0021): 建任务 → 评分标准 → 导入 → 认人 → 开批。
 * 原卷与作业是文件引用 —— 桌面是对话框给的路径, 手机(Web)是上传得到的 fileId。
 */
export interface GradingAutopilotRequest {
  name: string
  /** 考试卷必须有原卷; 日常作业可以不给 */
  kind: GradingTaskKind
  /** 日常作业的作业要求(一两句) */
  homeworkBrief?: string
  sampleRefs?: GradingFileRef[]
  homeworkRefs: GradingFileRef[]
  /** 班级名, 用来过滤花名册认人 */
  className?: string
  /** 不传: 考试卷标准 / 日常作业快改 */
  gradingStrategy?: GradingStrategy
  /**
   * 教师已经在页面自己的费用确认框里确认过极致 AI 模式的费用。
   * 只有页面链会传; 对话工具没有这个口子, 照旧走教师确认框。
   */
  extremeConfirmed?: boolean
}

/** 一键全包: 建好任务之后停在哪一步 */
export type AutopilotStage = 'rubric' | 'import' | 'identify' | 'run'

export interface GradingAutopilotSuccess {
  ok: true
  taskId: string
  name: string
  semester: string
  kind: GradingTaskKind
  rubricQuestions: number
  papers: number
  assigned: number
  unresolved: number
  /** 单学生多页: 续页并入该生名下卷的份数 */
  merged: number
  /** 唯一命中但该生名下卷已批改(补录)的学生名 */
  duplicates: string[]
  gradingStarted: boolean
  autoPublish: boolean
  /** 写进任务的流程策略 */
  gradingStrategy: GradingStrategy
  /** 给对话里的模型看的下一步(页面自己拼文案) */
  hint: string
}

/** 建好任务之后某一步没走完: 任务还在, 页面直接打开它 */
export interface GradingAutopilotFailure {
  ok: false
  taskId: string
  taskName: string
  stage: AutopilotStage
  /** 原始错误 */
  error: string
  hint: string
}

export type GradingAutopilotOutcome = GradingAutopilotSuccess | GradingAutopilotFailure

export interface GradingAPI {
  // [r] 任务列表(按更新时间倒序)
  listTasks: () => Promise<GradingResult<GradingTask[]>>
  // [r] 单个任务(含量规/试卷/AI结果/复核)
  getTask: (taskId: string) => Promise<GradingResult<GradingTask>>
  // [w] 新建任务(草稿态)
  createTask: (input: unknown) => Promise<GradingResult<GradingTask>>
  // [w] 更新元数据/量规(量规在 review/published 锁定)
  updateTask: (taskId: string, patch: unknown) => Promise<GradingResult<GradingTask>>
  // [c] 删除任务(连带扫描件) — UI 层应二次确认
  deleteTask: (taskId: string) => Promise<GradingResult<void>>
  // [w] 导入试卷(每批=一份试卷的多页)
  importPapers: (taskId: string, batches: ImportPaperBatch[]) => Promise<GradingResult<GradingTask>>
  // [w] 归组指派(null=取消归属)
  assignPaper: (
    taskId: string,
    paperId: string,
    studentName: string | null,
  ) => Promise<GradingResult<GradingTask>>
  // [w] 移除一份试卷(连带其文件)
  removePaper: (taskId: string, paperId: string) => Promise<GradingResult<GradingTask>>
  // [w] 多页归组人工合并: source 卷页面并入 anchor 卷(已批改卷拒绝)
  mergePapers: (
    taskId: string,
    anchorId: string,
    sourceId: string,
  ) => Promise<GradingResult<GradingTask>>
  // [w] 保存教师复核(改分/评语/总评)
  saveReview: (
    taskId: string,
    paperId: string,
    review: TeacherReview,
  ) => Promise<GradingResult<GradingTask>>
  // [w] 状态机迁移(非法迁移由服务层拒绝)
  setStatus: (taskId: string, status: GradingTaskStatus) => Promise<GradingResult<GradingTask>>
  // [w] 启动 AI 批改(异步作业:同步校验失败即返回错误,进度经 onProgress)
  run: (taskId: string, roster?: GradingRosterEntry[]) => Promise<GradingResult<void>>
  // [w] 重改指定试卷(覆盖上次 AI 结果与复核;异步作业,进度经 onProgress)
  regrade: (taskId: string, paperIds: string[]) => Promise<GradingResult<void>>
  // [w] 中止批改(返回是否确有进行中的作业)
  abort: (taskId: string) => Promise<GradingResult<boolean>>
  // [event] 批改进度(每份开始/完成/失败 + 整批 done)
  onProgress: (callback: (data: GradingProgressEvent) => void) => () => void
  // [event] 批完汇报(收尾、定下任务状态、决定发不发布之后才发;通知中心与汇报卡读它)
  onCompleted: (callback: (data: GradingCompletedEvent) => void) => () => void
  // [w] 一键全包: 建任务 → 评分标准 → 导入 → 认人 → 开批(异步作业,进度经 onProgress)。
  //     输入有问题直接失败; 建好任务之后某一步没走完时回执 ok=false 并带 taskId
  autopilot: (input: GradingAutopilotRequest) => Promise<GradingResult<GradingAutopilotOutcome>>
  // [r] 读取试卷扫描件(base64 预览)
  readPaperFile: (
    taskId: string,
    storedName: string,
  ) => Promise<GradingResult<{ mime: string; base64: string }>>
  // [w] 发布批改结果进学业管线(幂等;返回发布条数与跳过清单)
  publish: (taskId: string) => Promise<
    GradingResult<{
      published: number
      skipped: Array<{ paperId: string; studentName: string | null; reason: string }>
    }>
  >
  // [w] 从样卷照片识别量规草稿(走视觉模型,复用批改模型配置;无状态不落盘)
  extractRubric: (refs: GradingFileRef[]) => Promise<GradingResult<ExtractedRubricQuestion[]>>
  // [w] 评分标准自动细化: 参考答案→逐题扣分点(纯文本模型;无状态,教师校对后保存)
  refineRubric: (questions: RubricQuestion[]) => Promise<GradingResult<RefinedRubricMarks[]>>
  // [w] 日常作业换标准重批: 量规换成新的一份,清掉已有批改结果与复核,任务回到就绪(考试卷拒绝;UI 层应二次确认)
  replaceRubric: (taskId: string, rubric: RubricQuestion[]) => Promise<GradingResult<GradingTask>>
  // [w] 从卷面手写姓名/编号识别归属(视觉模型;唯一命中才自动指派)
  identifyPapers: (
    taskId: string,
    roster: GradingRosterEntry[],
  ) => Promise<GradingResult<IdentifyPapersResult>>
  // [w] 套打回写: 全任务定位四点检测(CV→AI 自动链;useAiFallback=false 只跑本地 CV)
  detectQuads: (
    taskId: string,
    opts?: { useAiFallback?: boolean },
  ) => Promise<GradingResult<{ task: GradingTask; results: OverlayQuadDetectResult[] }>>
  // [w] 套打回写: 保存单份试卷四点(人工四点校正)
  saveQuads: (
    taskId: string,
    paperId: string,
    quads: Array<PageQuad | null>,
  ) => Promise<GradingResult<GradingTask>>
  // [w] 套打回写: 保存纸张规格与试打校准
  saveOverlayPrint: (
    taskId: string,
    patch: OverlayPrintSettings,
  ) => Promise<GradingResult<GradingTask>>
  // [w] 套打回写: 静默连打(独立隐藏任务窗口;实际尺寸+无边距;order/duplexMode 值域校验)
  overlaySilentPrint: (
    taskId: string,
    opts: GradingPrintOptions,
  ) => Promise<GradingResult<PrintResult>>
  // [w] 套打回写: 母版标定(样卷留档+AI 模板逐题定位)
  calibrateOverlayTemplate: (
    taskId: string,
    refs: GradingFileRef[],
  ) => Promise<
    GradingResult<{
      task: GradingTask
      result: { located: number; missing: string[]; pages: number; quadsOk: number }
    }>
  >
  // [w] 成绩汇总 CSV Host 导出任务(返回一次性受控下载 ticket,无主机路径);
  //     rosterNames 是班级名单 —— 日常作业的「未交」只能从名单算出来,不传就不报未交
  exportSummaryCsv: (
    taskId: string,
    opts?: { fileName?: string; rosterNames?: string[] },
  ) => Promise<GradingResult<GradingDownloadTask>>
  // [w] 逐页批注 PDF Host 任务(隐藏窗口 + 精确纸型;返回受控下载 ticket)
  exportAnnotatedPdf: (
    taskId: string,
    opts: GradingPrintOptions,
  ) => Promise<GradingResult<GradingDownloadTask>>
}

export interface PrintResult {
  ok: boolean
  reason?: string
}
