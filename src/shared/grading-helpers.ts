// =============================================================
// 批改域纯函数(无 electron 依赖,渲染层/服务层/测试共用)
// - 生效分数合成: AI 分 + 教师覆盖(Submitty 口径: override 优先)
// - 文件名 → 学生匹配建议(上传归组用)
// =============================================================

import { truncateUtf16Safe } from './text-truncate'
import type {
  AiGradeResult,
  AiQuestionResult,
  GradingAttention,
  GradingPaper,
  GradingStrategy,
  GradingTask,
  GradingTaskKind,
  PresetMark,
  PrintDuplexMode,
  PrintOrder,
  RubricQuestion,
  UnrecognizedPaper,
} from './types'

/** 页边批注全文最长字数(边栏空间有限,超出截断) */
const MARK_NOTE_TEXT_MAX = 160

// ===== 题类推导(批注策略: 客观题只标符号/得分,主观题加页边批注) =====

export type QuestionKind = 'objective' | 'subjective'

const OBJECTIVE_TITLE_RE = /选择|单选|多选|判断|填空|连线|匹配/
const SUBJECTIVE_TITLE_RE = /作文|写作|论述|简答|问答|计算|解答|实验|证明|应用/

/**
 * 题类: 量规显式标注优先;缺省按标题关键词推导,仍无法判断按主观处理
 * (宁多一条批注,不漏一条)。旧任务无 type 字段也能直接受益。
 */
export function questionKind(q: Pick<RubricQuestion, 'title' | 'type'>): QuestionKind {
  if (q.type === 'objective' || q.type === 'subjective') return q.type
  if (OBJECTIVE_TITLE_RE.test(q.title)) return 'objective'
  if (SUBJECTIVE_TITLE_RE.test(q.title)) return 'subjective'
  return 'subjective'
}

/** 单题生效分: 教师覆盖 > AI 分; 两者皆无 → null */
export function effectiveQuestionScore(
  paper: Pick<GradingPaper, 'ai' | 'review'>,
  questionId: string,
): number | null {
  // batch132: 可选链防呆 — 损坏任务 review:{} 缺 questions 时原 [id]
  // 对 undefined 取属性 TypeError(getTask 已归一,此处兜底直调路径)。
  const override = paper.review?.questions?.[questionId]
  // 防呆: NaN/Infinity 也是 number,放行会让整卷总分变 NaN 通过发布门槛
  if (override && typeof override.score === 'number' && Number.isFinite(override.score)) {
    return override.score
  }
  // batch134: ai.questions 非数组容器守卫 — 损坏任务 ai:{questions:{}}
  // truthy 非 null,?? [] 不兜底,.find TypeError(batch132/133 只防 review 侧)。
  const aiQuestions = Array.isArray(paper.ai?.questions) ? paper.ai.questions : []
  // batch136: 元素级守卫 — questions:[null] 时 q.questionId TypeError
  const ai = aiQuestions.find((q) => q && typeof q === 'object' && q.questionId === questionId)
  return typeof ai?.score === 'number' && Number.isFinite(ai.score) ? ai.score : null
}

/**
 * 整卷生效分: 逐题合成后求和; 任一题目无生效分 → null(未批完/未覆盖完)。
 * 发布(P4)以非 null 为门槛。
 */
export function effectiveTotalScore(paper: Pick<GradingPaper, 'ai' | 'review'>): number | null {
  if (!paper.ai) return null
  // batch134: 非数组容器守卫同 effectiveQuestionScore — questions:{}
  // 时 .length/for-of TypeError。
  if (!Array.isArray(paper.ai.questions)) return null
  // batch136: 元素级守卫 — null/非对象元素过滤,不得取 questionId 崩
  const validQuestions = paper.ai.questions.filter((q) => q && typeof q === 'object')
  // batch126: 空题目数组(AI 解析退化产物)→ null — 原循环不执行返回 0,
  // 空结果卷伪装"已批 0 分"显示 0/满分并计入均分。
  // batch136: 全 null 元素过滤后为空同口径返回 null,不得伪装 0 分。
  if (validQuestions.length === 0) return null
  let total = 0
  for (const q of validQuestions) {
    const score = effectiveQuestionScore(paper, q.questionId)
    if (score === null) return null
    total += score
  }
  return total
}

/**
 * 按量规口径的整卷生效分: 对量规逐题取生效分求和,量规里任一题无生效分
 * (AI 结果缺该题且无教师覆盖)→ null。发布用它做门槛,消除「总分=AI 部分
 * 和、逐题缺一科」的自相矛盾记录;effectiveTotalScore(按 AI 结果自身
 * 逐题求和,缺题不感知)保留给渲染层旧口径。
 */
export function effectiveTotalScoreForRubric(
  paper: Pick<GradingPaper, 'ai' | 'review'>,
  rubric: RubricQuestion[],
): number | null {
  if (!paper.ai) return null
  // batch137: 元素守卫 — 量规含 null 元素时 q.id TypeError,过滤后求和
  const validRubric = (Array.isArray(rubric) ? rubric : []).filter(
    (q) => q && typeof q === 'object',
  )
  // batch126: 空量规无题目可合成 → null(与 effectiveTotalScore 同口径)
  if (validRubric.length === 0) return null
  let total = 0
  for (const q of validRubric) {
    const score = effectiveQuestionScore(paper, q.id)
    if (score === null) return null
    total += score
  }
  return total
}

/** 量规满分合计 */
export function rubricFullMark(rubric: RubricQuestion[]): number {
  // batch137: 元素守卫 — null 元素 q.fullMark TypeError,过滤后归约
  return (Array.isArray(rubric) ? rubric : [])
    .filter((q) => q && typeof q === 'object')
    .reduce((sum, q) => sum + (Number.isFinite(q.fullMark) ? q.fullMark : 0), 0)
}

// ===== 批改模式(流程档位)与双评合并 =====

/** 合法批改模式 */
export const GRADING_STRATEGIES: GradingStrategy[] = ['fast', 'standard', 'dual', 'extreme']

/** 校验/归一批改模式;非法或缺失一律回落 standard(推荐档) */
export function normalizeGradingStrategy(v: unknown): GradingStrategy {
  return typeof v === 'string' && (GRADING_STRATEGIES as string[]).includes(v)
    ? (v as GradingStrategy)
    : 'standard'
}

// ===== 任务类型(考试卷 / 日常作业) =====

/** 合法任务类型 */
export const GRADING_TASK_KINDS: readonly GradingTaskKind[] = ['exam', 'homework']

/** 归一任务类型;旧任务没有 kind、或值非法,一律按考试卷(不迁移历史数据) */
export function normalizeGradingKind(kind: unknown): GradingTaskKind {
  return typeof kind === 'string' && (GRADING_TASK_KINDS as string[]).includes(kind)
    ? (kind as GradingTaskKind)
    : 'exam'
}

/** 是否日常作业任务(不发布成绩,只出作业汇总) */
export function isHomeworkTask(task: { kind?: GradingTaskKind | null }): boolean {
  return normalizeGradingKind(task.kind) === 'homework'
}

/**
 * 双评分差阈值(高考网上阅卷口径: 约题目分值的 1/6,至少 1 分):
 * 两次评分差 ≤ 阈值取均值,超阈值记分歧交教师仲裁。
 */
export function dualTolerance(fullMark: number): number {
  const full = Number.isFinite(fullMark) && fullMark > 0 ? fullMark : 0
  return Math.max(1, Math.round(full / 6))
}

/**
 * 双评合并: 以主模型结果为基底,逐题与第二模型比对 —
 * 阈值内改写为均值分,超阈值保留主模型分并记入分歧清单。
 * 只在主结果中出现的题照抄(第二模型缺题不扩散);总分按合并后逐题重算。
 */
export function mergeDualResults(
  primary: AiGradeResult,
  secondary: AiGradeResult,
  rubric: RubricQuestion[],
): { merged: AiGradeResult; disputes: string[] } {
  // batch139: 容器+元素守卫 — rubric:[null]/secondary.questions:{}/
  // primary.questions:[null] 时裸 map 取 q.id/q.questionId/p.score TypeError
  // 双评管线崩(batch79 只锁 NaN 分值,与 effectiveTotalScoreForRubric 同口径)。
  const validRubric = (Array.isArray(rubric) ? rubric : []).filter(
    (q) => q && typeof q === 'object',
  )
  const secondQuestions = (Array.isArray(secondary?.questions) ? secondary.questions : []).filter(
    (q) => q && typeof q === 'object',
  )
  const primaryQuestions = (Array.isArray(primary?.questions) ? primary.questions : []).filter(
    (q) => q && typeof q === 'object',
  )
  const fullById = new Map(validRubric.map((q) => [q.id, q.fullMark]))
  const secondById = new Map(secondQuestions.map((q) => [q.questionId, q]))
  const disputes: string[] = []
  const questions: AiQuestionResult[] = primaryQuestions.map((p) => {
    const full = fullById.get(p.questionId)
    const s = secondById.get(p.questionId)
    // batch79: 主评非有限分(NaN/Infinity)须记分歧交教师仲裁 —
    // 否则 Math.abs(NaN-x)>tol 恒 false 不记分歧,均值/总分被污染成 NaN,
    // 落任务 JSON 序列化为 null,复核台/统计读到 null。与副评守卫对称。
    if (!Number.isFinite(p.score)) {
      disputes.push(p.questionId)
      return p
    }
    if (!s || !Number.isFinite(s.score)) return p
    // 防呆: 量规外题(AI 多输出的题 id)无满分口径,fullMark 落 0 会把
    // 双评一致分钳成 0 计入总分。无满分时只做均值/分歧,不钳制。
    const hasFull = typeof full === 'number' && Number.isFinite(full) && full > 0
    const tol = dualTolerance(hasFull ? full : 0)
    if (Math.abs(p.score - s.score) > tol) {
      disputes.push(p.questionId)
      return p
    }
    const avg = Math.floor((p.score + s.score) / 2 + 0.5)
    const score = hasFull ? Math.min(Math.max(avg, 0), full) : Math.max(avg, 0)
    if (score === p.score) return p
    return { ...p, score }
  })
  return {
    merged: {
      ...primary,
      questions,
      // batch79: 分歧题主评可能非有限,求和须过滤,保证合并总分有限不污染下游。
      totalScore: questions.reduce((sum, q) => sum + (Number.isFinite(q.score) ? q.score : 0), 0),
    },
    disputes,
  }
}

/**
 * Submitty 评分点合成: 从满分起加减所选 gcm_points,钳制到 [0, 满分]。
 * 下标越界/空选 → 满分(未点等于全对起点,由调用方决定是否写覆盖)。
 */
export function markScoreFromSelection(
  fullMark: number,
  marks: PresetMark[],
  selected: number[],
): number {
  let delta = 0
  for (const i of selected) {
    const m = marks[i]
    if (m && Number.isFinite(m.points)) delta += m.points
  }
  const cap = Number.isFinite(fullMark) && fullMark > 0 ? fullMark : 0
  return Math.min(Math.max(cap + delta, 0), cap)
}

/** 清洗量规评分点: 去掉空备注,保留有限分值 */
export function cleanPresetMarks(marks: PresetMark[] | undefined): PresetMark[] | undefined {
  if (!Array.isArray(marks) || marks.length === 0) return undefined
  const cleaned = marks
    .filter(
      (m) =>
        m && typeof m.note === 'string' && m.note.trim().length > 0 && Number.isFinite(m.points),
    )
    .map((m) => ({ points: m.points, note: m.note.trim() }))
  return cleaned.length > 0 ? cleaned : undefined
}

/** AI 结果按 questionId 索引(复核工作台渲染用) */
export function aiResultByQuestion(
  ai: AiGradeResult | undefined,
): Map<string, AiGradeResult['questions'][number]> {
  // batch134: 非数组容器守卫 — questions:{}/"str" 时 ?? [] 不兜底,
  // .map TypeError(复核工作台/打印直调路径)。
  const questions = Array.isArray(ai?.questions) ? ai.questions : []
  // batch136: 元素级守卫 — null/非对象元素过滤,不得取 questionId 崩
  return new Map(questions.filter((q) => q && typeof q === 'object').map((q) => [q.questionId, q]))
}

/** 打印/导出用的逐题得分行 */
export interface PaperMarkScoreRow {
  questionId: string
  title: string
  fullMark: number
  score: number | null
  /** 教师评语优先,否则 AI 评语 */
  comment: string
  /** AI 判分依据 */
  evidence: string
  /** 生效评分点说明(已点选) */
  markNotes: string[]
  /** 扣分说明(「-2 单位未换算」;AI 逐项给出,复核台/打印共用) */
  deductionNotes: string[]
}

/** 扣分项 → 展示文本(复核台/批阅报告/页边批注共用口径) */
export function formatDeductionNote(d: { points: number; reason: string }): string {
  return `-${d.points} ${d.reason}`
}

/**
 * 卷面批注痕迹(相对页宽高 0–1)。打印/屏幕共用同一份策略产物:
 * 卷面只落红笔符号/得分(✓/✗/12/28),页边批注全文放边栏,永不压作答。
 */
export interface PaperMarkOverlay {
  questionId: string
  title: string
  /** 题类: 客观题只落符号/得分,主观题才出页边批注 */
  kind: QuestionKind
  /** 判分结论(由生效分推导) */
  verdict: 'full' | 'zero' | 'partial'
  /** 卷面红笔短文: ✓(全对) / ✗(零分) / "12/28"(部分对) */
  mark: string
  /** 页边批注全文(题名+得分+评语);仅主观题且非全对时有值 */
  note: string
  page: number
  x: number
  y: number
  w: number
  h: number
}

function clipMarkText(s: string, max = MARK_NOTE_TEXT_MAX): string {
  const t = s.trim()
  if (t.length <= max) return t
  // batch96: 码点安全截断 — 原 slice 恰劈 emoji 代理对时打印出孤立代理乱码
  return `${truncateUtf16Safe(t, Math.max(0, max - 1))}…`
}

function formatMarkNote(m: PresetMark): string {
  const sign = m.points > 0 ? '+' : ''
  return `${sign}${m.points} ${m.note}`.trim()
}

/**
 * 按量规列出逐题生效分/评语(教师覆盖优先)。
 * 无 AI 结果时仍输出量规行,分数为 null。
 */
export function paperMarkScoreRows(
  paper: Pick<GradingPaper, 'ai' | 'review'>,
  rubric: RubricQuestion[],
): PaperMarkScoreRow[] {
  const aiById = aiResultByQuestion(paper.ai)
  // batch133: 损坏复核结构防呆 — review:{} 缺 questions 时 [q.id] TypeError;
  // comment:123 非字符串 .trim() TypeError(batch132 只修了 effectiveQuestionScore)。
  const reviewQuestions =
    paper.review?.questions && typeof paper.review.questions === 'object'
      ? paper.review.questions
      : {}
  const asText = (v: unknown): string => (typeof v === 'string' ? v : '')
  // batch139: 量规侧元素守卫 — rubric:[null] 时 q.id TypeError;
  // presetMarks/deductions 的 null 元素 formatMarkNote/formatDeductionNote
  // 读 m.points/d.points 崩(batch136/137 只守 ai/review 侧与总分函数)。
  const validRubric = (Array.isArray(rubric) ? rubric : []).filter(
    (q) => q && typeof q === 'object',
  )
  return validRubric.map((q) => {
    const ai = aiById.get(q.id)
    const rawOverride = (reviewQuestions as Record<string, unknown>)[q.id]
    const override =
      rawOverride && typeof rawOverride === 'object'
        ? (rawOverride as { marks?: number[]; comment?: unknown })
        : undefined
    // batch136: appliedMarks/deductions 容器守卫 — {} truthy 时 ?? [] 不兜底,
    // .includes/.map TypeError(与 override.marks 已有 Array.isArray 同口径)。
    const markIdx = Array.isArray(override?.marks)
      ? override.marks
      : Array.isArray(ai?.appliedMarks)
        ? ai.appliedMarks
        : []
    // batch139: presetMarks 容器+元素守卫 — {} 容器 .filter 崩;
    // [null] 被点选 formatMarkNote 读 m.points 崩。
    const presetMarks = (Array.isArray(q.presetMarks) ? q.presetMarks : []).filter(
      (m) => m && typeof m === 'object',
    )
    const markNotes = presetMarks.filter((_, i) => markIdx.includes(i)).map(formatMarkNote)
    // batch139: deductions 元素守卫 — [null] formatDeductionNote 读 d.points 崩
    const deductions = (Array.isArray(ai?.deductions) ? ai.deductions : []).filter(
      (d) => d && typeof d === 'object',
    )
    return {
      questionId: q.id,
      title: q.title,
      fullMark: q.fullMark,
      score: effectiveQuestionScore(paper, q.id),
      comment: asText(override?.comment ?? ai?.comment).trim(),
      evidence: asText(ai?.evidence).trim(),
      markNotes,
      deductionNotes: deductions.map(formatDeductionNote),
    }
  })
}

/**
 * 有卷面 box 的题 → 卷面痕迹(阅卷红笔口径,按量规题序稳定输出):
 * - 全对 → ✓(不打分、无批注,省墨省纸);
 * - 零分 → ✗,主观题仍给页边批注(解释原因);
 * - 部分对 → 红笔得分(如 12/28),仅主观题出页边批注(题名+得分+评语);
 * - 客观题一律不占页边批注;无生效分或无 box 的题不落痕迹(得分表里已有)。
 */
export function paperMarkOverlays(
  paper: Pick<GradingPaper, 'ai' | 'review'>,
  rubric: RubricQuestion[],
): PaperMarkOverlay[] {
  const aiById = aiResultByQuestion(paper.ai)
  const out: PaperMarkOverlay[] = []
  for (const row of paperMarkScoreRows(paper, rubric)) {
    const box = aiById.get(row.questionId)?.box
    if (!box || row.score === null) continue
    // batch140: find 守卫 — rows 已过滤但原始 rubric 含 null 时 q.id TypeError
    const kind = questionKind(
      rubric.find((q) => q && typeof q === 'object' && q.id === row.questionId) ?? {
        title: row.title,
      },
    )
    const scoreText = `${row.score}/${row.fullMark}`
    let verdict: PaperMarkOverlay['verdict']
    let mark: string
    if (row.fullMark > 0 && row.score >= row.fullMark) {
      verdict = 'full'
      mark = '✓'
    } else if (row.score <= 0) {
      verdict = 'zero'
      mark = '✗'
    } else {
      verdict = 'partial'
      mark = scoreText
    }
    // 页边批注: 仅主观题且非全对;评语(教师覆盖优先)缺省用 AI 判分依据;扣分说明紧跟得分
    const comment = row.comment || row.evidence || ''
    const deductionText = row.deductionNotes.join('；')
    const note =
      kind === 'subjective' && verdict !== 'full'
        ? clipMarkText(
            [row.title, scoreText, ...(deductionText.length > 0 ? [deductionText] : []), comment]
              .filter((s) => s.length > 0)
              .join(' '),
          )
        : ''
    out.push({
      questionId: row.questionId,
      title: row.title,
      kind,
      verdict,
      mark,
      note,
      page: box.page ?? 0,
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
    })
  }
  return out
}

// ===== 打印排序 / 复核优先级 =====

/** 连打排序合法值(渲染层下拉与 handler 校验共用) */
export const PRINT_ORDERS: PrintOrder[] = ['name-asc', 'name-desc', 'upload-asc']

export function isPrintOrder(v: unknown): v is PrintOrder {
  return typeof v === 'string' && (PRINT_ORDERS as string[]).includes(v)
}

/** 双面打印合法值(electron print/printToPDF 的 duplexMode 字段——字段名是 duplexMode,不是 duplex) */
export const PRINT_DUPLEX_MODES: PrintDuplexMode[] = ['simplex', 'shortEdge', 'longEdge']

export function isPrintDuplexMode(v: unknown): v is PrintDuplexMode {
  return typeof v === 'string' && (PRINT_DUPLEX_MODES as string[]).includes(v)
}

// ===== 样卷文件选择 =====

/**
 * 「从样卷识别」文件选择器放行的扩展名(渲染层对话框 filter 用)。
 * 与主进程 sample-ingest 的 isSampleExt 白名单保持同步——
 * tests/main/sample-ingest.test.ts 有两者一致性的契约断言,改任何一边先跑该测试。
 */
export const SAMPLE_PICK_EXTENSIONS: string[] = [
  'jpg',
  'jpeg',
  'png',
  'webp',
  'bmp',
  'heic',
  'heif',
  'tif',
  'tiff',
  'pdf',
  'docx',
  'md',
  'txt',
  'xlsx',
  'xls',
  'csv',
  'yaml',
  'yml',
  'zip',
]

/**
 * 连打前的试卷排序(从 useGradingMarksPrint 迁来共享——hook 文件含 i18n/toast
 * 渲染层依赖,主进程/共享测试不可直 import):
 * - name-asc(默认)/name-desc: 姓名 localeCompare(中文拼音序),未归组的排最后;
 * - upload-asc: 上传原序(按上传时间即 task.papers 顺序)。
 */
export function sortPapersForPrint<T extends GradingPaper>(
  papers: T[],
  order: PrintOrder = 'name-asc',
): T[] {
  if (order === 'upload-asc') return [...papers]
  const dir = order === 'name-asc' ? 1 : -1
  return [...papers].sort((a, b) => {
    const an = a.studentName ?? ''
    const bn = b.studentName ?? ''
    if (!an && bn) return 1
    if (an && !bn) return -1
    return an.localeCompare(bn, 'zh') * dir
  })
}

/**
 * 复核优先级(数字越小越先复核): 双评分歧(disputedQuestions>0)最优,
 * 其次含待斟酌题(confidence='medium' 或 'low': 转写复验仍读不准 / 边界复验取中位 /
 * 快改档模型自报没把握 / 极致档经仲裁),普通卷最后。纯排序权重,不改任何判分。
 */
export function reviewPriority(paper: Pick<GradingPaper, 'disputedQuestions' | 'ai'>): number {
  if ((paper.disputedQuestions?.length ?? 0) > 0) return 0
  // batch136: 容器+元素守卫 — questions:{} 时 ?? [] 不兜底 .filter TypeError;
  // questions:[null] 时 q.confidence TypeError(batch134 同族漏网)。
  const questions = Array.isArray(paper.ai?.questions) ? paper.ai.questions : []
  const unsure = questions.filter(
    (q) => q && typeof q === 'object' && (q.confidence === 'medium' || q.confidence === 'low'),
  ).length
  return unsure > 0 ? 1 : 2
}

// ===== 批完汇报: 有没有需要教师处理的卷 =====

export function collectGradingAttention(task: Pick<GradingTask, 'papers'>): GradingAttention {
  // 容器守卫与 reviewPriority 同口径: 历史损坏 JSON(papers 非数组、含 null)不得抛
  const papers = (Array.isArray(task?.papers) ? task.papers : []).filter(
    (p) => p && typeof p === 'object',
  )
  const unrecognized: UnrecognizedPaper[] = []
  const ids = new Set<string>()
  let failed = 0
  let lowConfidence = 0
  let disputed = 0
  for (const paper of papers) {
    if (paper.studentName == null) {
      // 有归属但没扫描件的空记录不算认不出(它本来就不代表一份交上来的作业)
      if (!Array.isArray(paper.files) || paper.files.length === 0) continue
      const identity = paper.identity
      unrecognized.push({
        paperId: paper.id,
        name: typeof identity?.name === 'string' ? identity.name : '',
        number: typeof identity?.number === 'string' ? identity.number : '',
        candidates: (Array.isArray(identity?.candidates) ? identity.candidates : []).filter(
          (c): c is string => typeof c === 'string' && c.trim().length > 0,
        ),
      })
      ids.add(paper.id)
    } else if (paper.status === 'failed') {
      failed++
      ids.add(paper.id)
    }
    const questions = Array.isArray(paper.ai?.questions) ? paper.ai.questions : []
    if (questions.some((q) => q && typeof q === 'object' && q.confidence === 'low')) {
      lowConfidence++
      ids.add(paper.id)
    }
    if (Array.isArray(paper.disputedQuestions) && paper.disputedQuestions.length > 0) {
      disputed++
      ids.add(paper.id)
    }
  }
  return { unrecognized, failed, lowConfidence, disputed, total: ids.size }
}

// ===== 文件名 → 学生匹配 =====

/** 归一化: 去扩展名/空白/分隔符,转小写(匹配用) */
function normalizeForMatch(s: string): string {
  return s
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[\s_\-·.()()[\]【】,，、]+/g, '')
    .toLowerCase()
}

export interface StudentCandidate {
  name: string
  aliases?: string[]
}

export interface PaperMatchResult {
  paperId: string
  fileName: string
  /** 建议归属(唯一命中才有); 多命中/未命中 → null */
  suggested: string | null
  /** 多命中时的全部候选(人工指认) */
  candidates: string[]
}

/**
 * 按文件名猜测归属学生: 文件名(归一化后)包含学生姓名/别名即视为命中。
 * 唯一命中 → suggested; 多命中 → suggested=null + candidates; 未命中 → 两者皆空。
 * 纯函数,不上姓名字典之外的外部依赖;最终归属永远由人工确认后落库。
 */
export function matchPaperFilesToStudents(
  files: Array<{ paperId: string; fileName: string }>,
  students: StudentCandidate[],
): PaperMatchResult[] {
  const pool = students.flatMap((s) =>
    [s.name, ...(s.aliases ?? [])].map((n) => ({ n, name: s.name })),
  )
  return files.map(({ paperId, fileName }) => {
    const normalized = normalizeForMatch(fileName)
    const hits = new Set<string>()
    for (const { n, name } of pool) {
      const nn = normalizeForMatch(n)
      if (nn.length > 0 && normalized.includes(nn)) hits.add(name)
    }
    const candidates = [...hits]
    return {
      paperId,
      fileName,
      suggested: candidates.length === 1 ? candidates[0] : null,
      candidates,
    }
  })
}

/** 卷面识别抽出的身份(姓名栏 / 学号或座号) */
export interface PaperIdentity {
  name: string
  number: string
}

/**
 * 编号归一:仅纯数字参与编号比较,去前导零后等价(01 ≡ 1)。
 * 非数字别名(如 entity_id 十六进制、班级/角色名)一律不进编号匹配,
 * 防止「考号 01」被 ent_xxx01 之类的尾巴误命中(2026-09-13 实测案例)。
 */
function normalizeNumberForMatch(s: string): string | null {
  // batch128: 仅剥「整数+.0+」尾缀 — 原全局去点把 Excel 格式化考号
  // '7.0' 拼成 '70' 误命中考号 70 的学生(grade-sheet compactId batch119
  // 同型)。小数非整数形态(7.5)不猜测,保持原样交 unmatched。
  const t = s.trim().replace(/\.0+$/, '').replace(/\s+/g, '')
  if (!/^\d+$/.test(t)) return null
  return t.replace(/^0+(?=\d)/, '')
}

/**
 * 把卷面姓名/编号对到学生名单。
 * 姓名唯一命中优先;否则编号对纯数字别名精确(含前导零等价)唯一命中;
 * 都歧义则 suggested=null,candidates 供人工指认。
 */
export function matchIdentityToStudents(
  identity: PaperIdentity,
  students: StudentCandidate[],
): { suggested: string | null; candidates: string[] } {
  const nameNorm = normalizeForMatch(identity.name)
  const num = normalizeNumberForMatch(identity.number)
  const nameHits = new Set<string>()
  const numberHits = new Set<string>()
  for (const s of students) {
    const labels = [s.name, ...(s.aliases ?? [])]
    for (const lab of labels) {
      const ln = normalizeForMatch(lab)
      if (
        nameNorm.length >= 2 &&
        ln.length >= 2 &&
        (nameNorm.includes(ln) || ln.includes(nameNorm))
      ) {
        nameHits.add(s.name)
      }
      if (num !== null) {
        const labNum = normalizeNumberForMatch(lab)
        if (labNum !== null && labNum === num) {
          numberHits.add(s.name)
        }
      }
    }
  }
  if (nameHits.size === 1) {
    const [only] = [...nameHits]
    return { suggested: only ?? null, candidates: [...nameHits] }
  }
  if (numberHits.size === 1) {
    const [only] = [...numberHits]
    return { suggested: only ?? null, candidates: [...numberHits] }
  }
  const both = [...nameHits].filter((n) => numberHits.has(n))
  if (both.length === 1) {
    return { suggested: both[0] ?? null, candidates: both }
  }
  return { suggested: null, candidates: [...new Set([...nameHits, ...numberHits])] }
}

// ===== 多页扫描件归组(≈ electronic_gradeable 一次提交多个文件) =====

function fileNameOf(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i >= 0 ? p.slice(i + 1) : p
}

/** 去掉扩展名。
 * batch115: 后缀须含字母才算扩展名 — 点号流水扫描仪输出 IMG.001/IMG.002
 * (无扩展名)原被剥成同一 img,两份不同试卷误并组。纯数字后缀保留。 */
function stripExt(name: string): string {
  return name.replace(/\.(?=[a-z0-9]*[a-z])[a-z0-9]+$/i, '')
}

/**
 * 从文件名抽出「同一份试卷」的归组键。
 * 明确页码标记(第N页 / pageN / pN)一律剥掉; trailing _1/_2 仅在剩余部分
 * 含中文名或非相机流水前缀时才归组,避免把 IMG_001/IMG_002 合成一份。
 */
export function paperGroupKey(fileName: string): string {
  const base = stripExt(fileName)
  // batch64: pN 页码标记加词边界 — 前导分隔符原可空,"group1/cup1"
  // 的尾 p+数字被当页码剥掉误合成一份。拉丁字母紧接的 p 须有分隔符
  // (或位于词首)才算页码;中文尾接 p 无歧义仍允许紧贴。
  const explicit = base
    .replace(
      /(?:第\s*\d{1,3}\s*页|(?<![A-Za-z])p(?:age|g)?\s*\d{1,3}|[\s_\-·.]+p(?:age|g)?\s*\d{1,3})$/i,
      '',
    )
    .replace(/[\s_\-·.]+$/g, '')
  if (explicit !== base && explicit.length > 0) return explicit.toLowerCase()
  const indexMatch = base.match(/(?:[\s_\-·.]+)(\d{1,2})$/)
  if (indexMatch) {
    const rest = base.slice(0, base.length - indexMatch[0].length)
    const camera = /^(img|scan|dsc|photo|pic|image|screenshot)/i.test(rest)
    if (rest.length > 0 && (/[\u4e00-\u9fff]/.test(rest) || (rest.length >= 2 && !camera))) {
      return rest.toLowerCase()
    }
  }
  return base.toLowerCase()
}

/** 选中的扫描件: 桌面是路径, 网页版(含桌面主窗口)是上传得到的 fileId; name 是原文件名(归组靠它) */
export interface PaperImportFile {
  name: string
  path?: string
  fileId?: string
}

/** 按归组键分批; 组间保持首次出现的顺序, 组内保持原选择顺序 */
function groupByKey<T>(items: T[], keyOf: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>()
  const order: string[] = []
  for (const item of items) {
    const key = keyOf(item)
    let list = groups.get(key)
    if (!list) {
      list = []
      groups.set(key, list)
      order.push(key)
    }
    list.push(item)
  }
  return order.map((key) => groups.get(key) ?? [])
}

/**
 * 把选中的扫描件(桌面路径 / 网页版上传的 fileId)分成「一份试卷一批文件」。
 * 归组只看原文件名, 不看路径 —— 网页版上没有路径, 规则与 groupPaperImportPaths 同一套。
 */
export function groupPaperImportFiles<T extends PaperImportFile>(
  files: T[],
): Array<{ files: T[] }> {
  return groupByKey(files, (file) => paperGroupKey(file.name)).map((group) => ({ files: group }))
}

/**
 * 把选中的扫描件路径分成「一份试卷一批文件」。
 * 同名多页归到同一批,组间/组内保持原选择顺序。
 */
export function groupPaperImportPaths(paths: string[]): Array<{ files: Array<{ path: string }> }> {
  const picked = paths.filter((p): p is string => typeof p === 'string' && p.length > 0)
  return groupByKey(picked, (p) => paperGroupKey(fileNameOf(p))).map((files) => ({
    files: files.map((path) => ({ path })),
  }))
}
