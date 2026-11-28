// =============================================================
// grading/task-guards — 批改任务的入参/落盘名守卫(纯函数)
//
// 从 grading-service.ts 抽出(batch148)。原来这些守卫和 20 多个任务方法
// 混在同一个 1100 行类文件里,导致:
//   - 想给守卫补测试就得起整套 service 存储;
//   - 守卫的取值域散落三处(GRADING_STRICTNESS 与 prompt-shared 的
//     GRADING_MODES 是同一份枚举的两次定义,改一处漏一处时批改口径
//     在一侧合法、另一侧抛错)。
// 现统一到本模块:纯函数、无副作用、可直接单测;取值域复用
// prompt-shared 的 GRADING_MODES(全产品唯一来源)。
//
// 注意:这里是"防脏输入/防路径拼接"的第一道闸,抛错文案会经 IPC 信封
// 直接给到教师,改文案时同步 `tests/main/grading-task-guards.test.ts`。
// =============================================================

import { isRealIsoDate } from '@shared/academic-time'
import { GRADING_STRATEGIES } from '@shared/grading-helpers'
import { truncateUtf16Safe } from '@shared/text-truncate'
import type { GradingStrictness, RubricQuestion } from '@shared/types'
import { GRADING_MODES } from './prompt-shared'

/** 生成任务/试卷 id(`${prefix}-${毫秒}-${随机段}`) */
export function newGradingId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/** 校验批改口径;undefined 放行(缺省 normal),非法值抛错 */
export function assertGradingMode(mode: unknown): void {
  if (mode !== undefined && !(GRADING_MODES as readonly string[]).includes(mode as string)) {
    throw new Error(`非法批改口径: ${String(mode)}(${GRADING_MODES.join('/')})`)
  }
}

/** 校验批改模式;undefined 放行(缺省 standard),非法值抛错 */
export function assertGradingStrategy(strategy: unknown): void {
  if (strategy !== undefined && !(GRADING_STRATEGIES as string[]).includes(strategy as string)) {
    throw new Error(`非法批改模式: ${String(strategy)}(${GRADING_STRATEGIES.join('/')})`)
  }
}

/** 任务 id 白名单(防路径拼接攻击) */
export function assertTaskId(id: string): void {
  if (!/^grading-[a-z0-9-]+$/i.test(id)) {
    throw new Error(`非法任务 id: ${id}`)
  }
}

/** 试卷 id 白名单(防路径拼接攻击) */
export function assertPaperId(id: string): void {
  if (!/^paper-[a-z0-9-]+$/i.test(id)) {
    throw new Error(`非法试卷 id: ${id}`)
  }
}

/** 存储文件名净化(保留中文,去路径分隔符等危险字符) */
export function safeStoredName(name: string): string {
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
export function assertExamDate(value: unknown): void {
  if (value === undefined) return
  if (typeof value !== 'string' || !isRealIsoDate(value.trim())) {
    throw new Error('examDate 必须是真实历法日期字符串(YYYY-MM-DD)')
  }
}

/** 入参对象形状检查(四点/校准等松散结构用) */
export function isRecordLike(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

/** MIME 由扩展名推导(白名单已保证) */
export function mimeFromExt(ext: string): string {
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

/** 量规结构校验(id 唯一/标题非空/满分为正/评分点数值合法),非法抛错 */
export function validateRubric(rubric: RubricQuestion[]): void {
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

/**
 * 批改口径归一(与 prompt-shared 同源):任务落库/读取路径用。
 * 与 assertGradingMode 的分工:入参写库前"拒绝非法",读取历史数据时"兜底归一"。
 */
export function coerceGradingMode(mode: unknown): GradingStrictness {
  return (GRADING_MODES as readonly string[]).includes(mode as string)
    ? (mode as GradingStrictness)
    : 'normal'
}
