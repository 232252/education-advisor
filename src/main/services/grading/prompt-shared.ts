// =============================================================
// grading/prompt-shared — 批改 prompt 的公共件(纯函数/常量)
//
// 背景:三档批改口径(严格/正常/宽松)的常量表、口径中文名、
// 评分点格式化、以及判分/坐标用的单位钳制,原先在
// grading-pipeline / staged-pipeline / extreme-pipeline 里各自复制。
// 典型事故形态:口径文案改了一处、另两处还是旧文案,教师选的
// 「严格」在两个批改策略下给分松紧不一致且无任何报错。
//
// 本模块是这些件的唯一来源;新增批改策略(如 dual)时直接复用,
// 不要在各 pipeline 内再写一份。
// =============================================================

import { normalizeGradingKind } from '@shared/grading-helpers'
import type { GradingStrictness, RubricQuestion } from '@shared/types'

/** 合法批改口径(顺序即 UI 顺序;非法值一律归 normal) */
export const GRADING_MODES: readonly GradingStrictness[] = ['strict', 'normal', 'lenient']

/** 口径归一:非法/脏值兜底 'normal'(防脏配置落库后批改行为漂移) */
export function normalizeGradingMode(mode: unknown): GradingStrictness {
  return GRADING_MODES.includes(mode as GradingStrictness) ? (mode as GradingStrictness) : 'normal'
}

/** 口径中文名(注入 prompt / 日志 / 报错文案) */
export function gradingModeLabel(mode: GradingStrictness): string {
  return mode === 'strict' ? '严格' : mode === 'lenient' ? '宽松' : '正常'
}

/**
 * 三档批改口径的给分松紧规则(注入 prompt;normal 为基线,不另加松紧条目)。
 * 这是全产品唯一的松紧口径措辞来源 —— 所有批改策略(标准/双评/极致)都读这里,
 * 新增条目直接加在对应档位,不要在某个 pipeline 内另补一份。
 */
export const MODE_RULES: Record<GradingStrictness, string[]> = {
  strict: [
    '按评分标准逐点从严核对: 步骤缺失/跳步、符号或单位错误、表述不严谨、未化简到要求形式,每处都按评分点扣分',
    '结果正确但过程不完整的,只给结果对应的部分分,过程分不给',
    '字迹或表述不清的按未达标处理,保守给分,不做善意解读',
    '同一处错误在本题与后续题中重复传导的,后续题同样扣分(不重复豁免)',
  ],
  normal: [
    '按评分标准常规给分: 对给分、错扣分,过程分与结果分按标准划分,字迹不清时保守给分并在 comment 说明',
  ],
  lenient: [
    '思路和方法正确、结果正确即给该题绝大部分分数: 笔误、漏写单位、誊抄错误等小瑕疵每处最多扣 1 分',
    '结果错误但公式与思路正确的,给过程分为主,不因结果错全扣',
    '字迹不清时按最合理解读给分,不因卷面潦草减分',
    '给分处于两档之间时,向有利于学生的方向裁量,并在 comment 点出可改进处',
  ],
}

/**
 * 日常作业的批改口径(注入 prompt): 与给分松紧口径并列,四档都读这里。
 * 作业不是考试 —— 看重「会不会、对不对」,并给一句能照着订正的话。
 * 这里的「每道没得满分的题都写 comment(包括客观题)」是有意覆盖考试卷的
 * 「客观题不要写 comment」: 作业没有讲评课,订正全靠这一句。
 */
export const HOMEWORK_RULES: string[] = [
  '这是日常作业,不是考试: 逐题判断做对没有,做对给满分、做错不给分;思路与结果都对时,过程里的小瑕疵从宽',
  '没做完整的题按做对的部分给分',
  '每道没得满分的题都要写 comment(包括客观题): 一句话说清错在哪里、该怎么订正,面向学生,30 字以内;做对的题不写',
  '空着没做的题 score 给 0,comment 标注「未做」',
]

/** 任务类型对应的附加口径: 日常作业给作业口径,考试卷(含缺省/非法值)不给 */
export function kindRules(kind: unknown): string[] {
  return normalizeGradingKind(kind) === 'homework' ? HOMEWORK_RULES : []
}

/**
 * 评分点清单格式化(注入 prompt):` | 评分点: [0] 步骤缺失 (+2);[1] 单位错 (-1)`
 * 无评分点时返回空串(调用方直接拼接,不产生多余分隔符)。
 */
export function formatPresetMarks(q: RubricQuestion): string {
  const marks = q.presetMarks ?? []
  if (marks.length === 0) return ''
  const items = marks
    .map((m, i) => {
      const pts = m.points > 0 ? `+${m.points}` : String(m.points)
      return `[${i}] ${m.note.replace(/\s+/g, ' ').trim()} (${pts})`
    })
    .join('；')
  return ` | 评分点: ${items}`
}

/**
 * 单位归一化坐标/比例钳到 [0,1]。
 * 注意 NaN 会原样传播(Math.min/max 语义)—— 调用方必须先做有限性校验,
 * 不要把 clampUnit 当作 NaN 兜底(套打坐标 NaN 会静默落成整页偏移)。
 */
export function clampUnit(n: number): number {
  return Math.min(1, Math.max(0, n))
}
