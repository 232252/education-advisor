// =============================================================
// 批改域 (Grading) 类型 — 内置 AI 批改作业子系统
//
// 数据模型以 Submitty 改卷链路为蓝本(参照 vendor/submitty/sql/)：
//   GradingTask      ≈ gradeable + electronic_gradeable(任务/窗口)
//   RubricQuestion   ≈ gradeable_component(题目组件: 满分/评分标准)
//   PresetMark       ≈ gradeable_component_mark(预设评分点 gcm_points/gcm_note)
//   GradingPaper     ≈ electronic_gradeable_data + _version(一次提交)
//   AiQuestionResult ≈ autograding_testcase_data(逐项得分)+依据
//   TeacherReview    ≈ gradeable_component_data(TA 改分) + grade_override(覆盖)
// =============================================================

import type { PageQuad } from '../grading-geometry'

/** 任务状态机: 草稿→就绪→AI批改中→待复核→已发布 */
export type GradingTaskStatus = 'draft' | 'ready' | 'grading' | 'review' | 'published'

/**
 * 批改口径(给分松紧): strict=按步从严/瑕疵必扣, normal=常规,
 * lenient=思路对从宽/小瑕疵少扣。影响批改 prompt 的给分松紧,不改量规本身。
 */
export type GradingStrictness = 'strict' | 'normal' | 'lenient'

/**
 * 批改模式(流程档位): fast=快改(整卷一次调用,不复验),
 * standard=标准(逐题细改+定位裁剪+条件复验,推荐), dual=双评
 * (两个视觉模型各自独立批改,阈值内取均值,分歧题交教师仲裁)。
 * 与 gradingMode(给分松紧口径)正交。
 */
export type GradingStrategy = 'fast' | 'standard' | 'dual' | 'extreme'

/**
 * 任务类型: exam=考试卷(缺省;旧任务 JSON 没有这个字段), homework=日常作业。
 * 日常作业不要求量规(留空时 AI 从学生作业拟定题目与判定要点),
 * 不发布成绩,只出作业汇总。与批改模式、批改口径都正交。
 */
export type GradingTaskKind = 'exam' | 'homework'

/** 批阅痕迹/套打连打的试卷排序: 姓名升序(默认)/姓名倒序/上传原序 */
export type PrintOrder = 'name-asc' | 'name-desc' | 'upload-asc'

/** 双面打印(electron print/printToPDF 的 duplexMode 字段值域;字段名是 duplexMode 非 duplex) */
export type PrintDuplexMode = 'simplex' | 'shortEdge' | 'longEdge'

/** 预设评分点(≈ gradeable_component_mark) */
export interface PresetMark {
  points: number
  note: string
}

/** 量规题目(≈ gradeable_component) */
export interface RubricQuestion {
  /** 任务内唯一,如 q-1 / q-2 */
  id: string
  /** 题号/题名 */
  title: string
  /**
   * 题类: objective=客观(选择/判断/填空,只标✓/✗/得分)
   * subjective=主观(简答/计算/作文,加页边批注)。缺省按标题关键词推导。
   */
  type?: 'objective' | 'subjective'
  /** 满分(≈ gc_max_value) */
  fullMark: number
  /** 参考答案/评分标准(喂给 AI 的判分依据) */
  referenceAnswer?: string
  /** 可选预设评分点(≈ gcm_*) */
  presetMarks?: PresetMark[]
  order: number
}

export type GradingPaperStatus = 'unassigned' | 'pending' | 'graded' | 'failed'

/** 试卷扫描件文件记录 */
export interface PaperFile {
  /** 原始文件名(展示用) */
  name: string
  /** 存储文件名(files/<taskId>/ 下唯一) */
  storedName: string
  mime: string
  bytes: number
}

/** 卷面批注框(相对该页宽高的 0–1 比例,供复核台叠字) */
export interface GradeAnnotationBox {
  /** 试卷图片页下标(0 起) */
  page: number
  x: number
  y: number
  w: number
  h: number
}

/** 套打校准(试打实测录入): 缩放 + 全局平移 */
export interface OverlayCalibration {
  dxMm: number
  dyMm: number
  scalePct: number
}

/**
 * 母版标定(Tier B): 样卷留档 + 模板逐题作答区。
 * 标定后全班痕迹位统一走模板坐标(消除逐卷 AI box 抖动,
 * 学生卷不再需要自己的定位四点);模板缺的题回落该卷 AI box。
 */
export interface OverlayTemplate {
  /** 样卷页存档记录(files/<taskId>/template/ 下) */
  files: PaperFile[]
  /** 每页定位四点(页下标对齐;null=该页未定位) */
  quads?: Array<PageQuad | null>
  /** 逐题作答区(模板图 0-1 坐标,questionId → box) */
  boxes?: Record<string, GradeAnnotationBox>
  calibratedAt?: string
}

/** 套打回写设置(任务级) */
export interface OverlayPrintSettings {
  /** 纸张规格 id(@shared/grading-geometry PAPER_SPECS) */
  paperSpecId?: string
  calibration?: OverlayCalibration
  /** 静默连打记忆的打印机名 */
  deviceName?: string
}

/** AI 单题结果(≈ autograding_testcase_data 逐项得分 + 判分依据) */
export interface AiQuestionResult {
  questionId: string
  score: number
  /** 判分依据(对应评分标准的哪一条/哪一步) */
  evidence?: string
  /** 单题评语 */
  comment?: string
  /** AI 选用的评分点下标(对应 RubricQuestion.presetMarks) */
  appliedMarks?: number[]
  /** 错题/评语在卷面上的位置(没有则复核台只在右侧展示) */
  box?: GradeAnnotationBox
  /**
   * 扣分说明(未得满分的题逐项列出): points 为扣掉的分数(正数),
   * reason 为面向学生的扣分原因。满分题不应有扣分项。
   */
  deductions?: Array<{ points: number; reason: string }>
  /**
   * 判分置信度(不改分数,只影响复核排序): 客观题转写复验后仍读不准、
   * 主观题贴边界复验分歧取中位的题标 'medium'——参考包 M 级口径
   * 「采信但登记待复核」;缺省视为高置信。经 grading-service
   * paper.ai=result 原样透传落库。
   */
  confidence?: 'high' | 'medium' | 'low'
}

/** AI 批改结果(整份试卷) */
export interface AiGradeResult {
  questions: AiQuestionResult[]
  totalScore: number
  model: { provider: string; model: string }
  usage?: {
    input: number
    output: number
    cacheRead?: number
    cacheWrite?: number
  }
  finishedAt: string
}

/** 教师复核(≈ TA component_data 改分 + grade_override) */
export interface TeacherReview {
  /** 逐题覆盖: 缺省项沿用 AI 分; marks 为点选的评分点下标 */
  questions: Record<string, { score?: number; comment?: string; marks?: number[] }>
  overallComment?: string
  reviewedAt: string
}

/** 卷面身份识别留痕:读到什么记什么,归组与否都保留供复核/排查 */
export interface PaperIdentityRecord {
  /** 卷面读到的姓名原文(空 = 未读出/字迹不清) */
  name: string
  /** 卷面读到的编号原文(学号/座号/考号,原样含前导零) */
  number: string
  /** 名单匹配候选(歧义时供一键指认;空 = 名单里对不上) */
  candidates: string[]
  /** 唯一命中并已自动归组的学生名 */
  matched?: string
  readAt: string
}

/** 一份试卷(一个学生的一次提交,可含多页扫描) */
export interface GradingPaper {
  id: string
  /** 归属学生(null = 未归组) */
  studentName: string | null
  files: PaperFile[]
  uploadedAt: string
  status: GradingPaperStatus
  ai?: AiGradeResult
  /** 双评模式: 第二模型的独立批改结果(原始保留,供复核台双屏对比) */
  aiSecondary?: AiGradeResult
  /** 双评分歧题(两次评分差超阈值,置顶复核由教师仲裁) */
  disputedQuestions?: string[]
  /** 批改失败原因 */
  error?: string
  review?: TeacherReview
  /** 最近一次卷面身份识别的结果 */
  identity?: PaperIdentityRecord
  /**
   * 套打定位四点(页下标对齐;null=该页未定位)。
   * 自动链 CV→AI 产出,人工四点可覆盖;详见 @shared/grading-geometry。
   */
  overlayQuads?: Array<PageQuad | null>
}

/** 批改任务(≈ gradeable) */
export interface GradingTask {
  id: string
  name: string
  semester: string
  classId?: string
  className?: string
  subjectId?: string
  /** 考试/作业日期(yyyy-mm-dd,发布时作为 ExamDef.date) */
  examDate?: string
  status: GradingTaskStatus
  /** 批改口径(缺省 normal);影响批改 prompt 的给分松紧 */
  gradingMode?: GradingStrictness
  /** 批改模式(缺省 standard);fast/standard/dual/extreme 见 GradingStrategy */
  gradingStrategy?: GradingStrategy
  /** 任务类型(缺省 exam;旧任务没有这个字段,读取时用 normalizeGradingKind 归一) */
  kind?: GradingTaskKind
  /** 日常作业的作业要求(教师写的一两句;AI 拟定标准与批改时给模型参考) */
  homeworkBrief?: string
  /** 评分标准是 AI 从学生作业拟定的(教师没录量规);详情页据此提示核对,教师改过即摘掉 */
  rubricDraftedByAi?: boolean
  /** 日常作业的讲评建议(批改结束时由模型写的一段话;换标准重批时清掉) */
  homeworkNotes?: string
  /** 考试卷的结果摘要(批改结束时由模型写的三到五句;重改后分数变了就重写) */
  completionSummary?: string
  rubric: RubricQuestion[]
  papers: GradingPaper[]
  createdAt: string
  updatedAt: string
  /** 发布时间与生成的考试 ID(发布后回填) */
  publishedAt?: string
  publishedExamId?: string
  /** batch105: 首次发布锚定的溯源 note — 任务改名后重发布对账仍按
   *  锚定值清理旧生成绩(原按当前 task.name 现算,改名即失配留幽灵成绩) */
  publishedNote?: string
  /** 套打回写设置(纸张规格 + 试打校准) */
  overlayPrint?: OverlayPrintSettings
  /** 套打母版标定(样卷留档 + 模板逐题作答区) */
  overlayTemplate?: OverlayTemplate
}

/** 一份认不出的卷(有扫描件、没有归属)在批完汇报里的形态 */
export interface UnrecognizedPaper {
  paperId: string
  /** 卷面读到的姓名原文(没读出为空串) */
  name: string
  /** 卷面读到的编号原文(学号/考号) */
  number: string
  /** 名单里的候选名 */
  candidates: string[]
}

/**
 * 需要教师处理的卷的四类清单。自动发布前看它(有任何一类就不发布,任务停在待复核),
 * 批完汇报与详情页的汇报卡也读它 —— 判据只有这一份(collectGradingAttention)。
 */
export interface GradingAttention {
  /** 认不出的卷: 有扫描件、没有归属 */
  unrecognized: UnrecognizedPaper[]
  /** 批改失败的份数 */
  failed: number
  /** 带「把握低」的题的份数(「中」是采信但登记待复核,不算) */
  lowConfidence: number
  /** 双评分歧的份数 */
  disputed: number
  /** 涉及的卷数: 一份卷同时属于几类只算一次 */
  total: number
}

/**
 * 批完汇报(grading:completed 的载荷,主→渲染推送)。
 * 收尾、定下任务状态、决定发不发布之后才发 —— 页面收到时任务已是终态。
 */
export interface GradingCompletedEvent {
  taskId: string
  taskName: string
  kind: GradingTaskKind
  /** 收尾后的任务状态(review=待复核,published=已发布,ready=没有批出任何结果) */
  status: GradingTaskStatus
  /** 这一轮批好的份数 / 批改失败的份数 */
  gradedCount: number
  failedCount: number
  aborted: boolean
  /** 这一轮批完之后自动发布了 */
  published: boolean
  /** 想自动发布但有需要教师处理的卷,拦下了(任务停在待复核) */
  heldBack: boolean
  /** 需要教师处理的卷 */
  attention: GradingAttention
  /** 一段话: 日常作业是讲评建议,考试卷是结果摘要;没写出来就不带 */
  summary?: string
  /** 没能开始批改的原因(AI 拟定作业标准失败等;任务回到就绪) */
  error?: string
}

/** AI 批改进度事件(主→渲染推送) */
export interface GradingProgressEvent {
  taskId: string
  phase: 'start' | 'identify' | 'stage' | 'graded' | 'failed' | 'done'
  paperId?: string
  studentName?: string
  index?: number
  total?: number
  /** phase=stage: 当前批次的阶段名(如「定位版面」「批改 三、计算题」) */
  stage?: string
  /** phase=stage: 批次序号(1 起)与该卷批次总数 */
  stageIndex?: number
  stageTotal?: number
  /** phase=graded: 本份得分; phase=failed: 错误信息 */
  score?: number
  error?: string
  /** phase=done 汇总 */
  gradedCount?: number
  failedCount?: number
  aborted?: boolean
  /** phase=failed / done: 这一步是「AI 拟定作业标准」失败(任务回到就绪),不是某一份卷失败 */
  prepare?: boolean
}
