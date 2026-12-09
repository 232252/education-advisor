// =============================================================
// Grading Summary Export — 成绩汇总 CSV(纯函数 builder)
// 口径:
//   - 学生行只收录"有归属学生 + 有 AI 结果 + 量规口径总分完整 + 同学生
//     首份"的试卷——与 publishTask 的 skipped 门径一致,跳过的卷不进
//     学生行(不以部分和冒充总分);
//   - 逐题分与总分走 grading-helpers 的 effectiveQuestionScore /
//     effectiveTotalScoreForRubric(教师覆盖优先),与发布同口径;
//   - utf-8-sig(\uFEFF 开头,Excel 双击直开不乱码);字段含逗号/引号/
//     换行时按 RFC 4180 双引号转义;
//   - 末尾统计块: 平均/最高/最低/中位数 + 按满分比例的分数段人数。
// 写盘由 grading-handlers 的 export-summary-csv handler 完成(路径来自
// 渲染层保存对话框),本模块不碰 IO。
// =============================================================

import {
  effectiveQuestionScore,
  effectiveTotalScoreForRubric,
  isHomeworkTask,
  rubricFullMark,
} from '@shared/grading-helpers'
import { buildHomeworkStats } from '@shared/homework-summary'
import type { GradingTask } from '@shared/types'

/**
 * CSV 字段转义: 含逗号/引号/换行的字段用双引号包裹(RFC 4180)。
 * 防呆: 文本以 = + - @ 开头时前置单引号中和 — 否则 Excel 打开
 * 把单元格当公式执行(CSV 注入,如 =HYPERLINK 钓鱼)。数值列不中和
 * (负数分数是合法数值,不是公式)。
 */
function csvCell(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? '' : String(v)
  // batch82: 跳过前导 \t\r 再判公式前缀 — Excel 会忽略前导 Tab/CR 仍执行公式
  // (OWASP 0x09/0x0D 绕过),原 /^[=+\-@]/ 只判首字符漏掉 "\t=HYPERLINK(...)"。
  // batch136: 字符类补空格 — ' =1+1'(0x20 前导)原不中和,与 csv-tools 同口径。
  if (typeof v === 'string' && /^[\t\r ]*[=+\-@]/.test(s)) s = `'${s}`
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function fmtScore(n: number): number {
  return Math.round(n * 100) / 100
}

/** 中位数: 奇数取中间,偶数取中间两数均值(统一 round 2 位) */
export function medianOf(scores: number[]): number | null {
  if (scores.length === 0) return null
  const sorted = [...scores].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const midVal = sorted[mid]
  if (midVal === undefined) return null
  // batch120: 奇数分支同样 fmtScore — 原直接返回 midVal,含小数分数时
  // 输出 43.33… 长尾小数,与平均/最高/最低口径背离。
  if (sorted.length % 2 === 1) return fmtScore(midVal)
  const below = sorted[mid - 1]
  return below === undefined ? fmtScore(midVal) : fmtScore((below + midVal) / 2)
}

/** 分数段(按总分/满分比例): [label, minRatio, maxRatio) 递减排列 */
const SCORE_BANDS: Array<{ label: string; min: number }> = [
  { label: '优秀(≥90%)', min: 0.9 },
  { label: '良好(80%~90%)', min: 0.8 },
  { label: '中等(70%~80%)', min: 0.7 },
  { label: '及格(60%~70%)', min: 0.6 },
  { label: '不及格(<60%)', min: Number.NEGATIVE_INFINITY },
]

/** 没得满分的人数占已批份数的比例(一位小数);没人批过时留空 */
function notFullRate(notFull: number, graded: number): string {
  if (graded <= 0) return ''
  return `${Math.round((notFull / graded) * 1000) / 10}%`
}

/**
 * 日常作业在统计块之后追加的四段: 交收情况 / 按题情况 / 订正清单 / 讲评建议。
 * 统计口径与详情页汇总卡、讲评建议的提示词同源(shared/homework-summary):
 * 没有名单时未交写「未统计」(不等于全班都交了);一份都没批时订正清单不写「无」。
 */
function homeworkLines(task: GradingTask, rosterNames: readonly string[]): string[] {
  const stats = buildHomeworkStats(task, rosterNames)
  const count = (n: number, unit: string, names: string[] = []) =>
    n > 0 ? [`${n} ${unit}`, names.join('、')] : ['无']
  const lines: string[] = []
  const row = (cells: Array<string | number | null | undefined>) =>
    lines.push(cells.map(csvCell).join(','))
  lines.push('')
  row(['作业汇总'])
  row(['已交', ...count(stats.submitted.length, '人', stats.submitted)])
  row([
    '未交',
    ...(stats.rosterCount > 0
      ? count(stats.missing.length, '人', stats.missing)
      : ['未统计(没有名单)']),
  ])
  if (stats.unassigned > 0) row(['未归组', `${stats.unassigned} 份`])
  if (stats.failed > 0) row(['批改失败', `${stats.failed} 份`])
  lines.push('')
  row(['按题情况'])
  row(['序号', '题目', '满分', '已批份数', '没得满分人数', '其中0分人数', '没得满分比例'])
  stats.questions.forEach((q, i) => {
    row([i + 1, q.title, q.fullMark, q.graded, q.notFull, q.zero, notFullRate(q.notFull, q.graded)])
  })
  lines.push('')
  row(['订正清单'])
  if (stats.graded === 0) {
    row(['还没有批改结果'])
  } else if (stats.corrections.length === 0) {
    row(['无'])
  } else {
    row(['姓名', '需要订正的题'])
    for (const c of stats.corrections) {
      row([c.studentName, c.questions.map((q) => q.title).join('、')])
    }
  }
  lines.push('')
  row(['讲评建议', task.homeworkNotes?.trim() || '(还没有)'])
  return lines
}

/**
 * 构造成绩汇总 CSV 全文(含 \uFEFF BOM,utf-8 直写即 utf-8-sig)。
 * 纯函数: 同一 task 输出确定。
 * 日常作业(kind=homework)不按考试分档: 统计块之后换成作业汇总四段;
 * rosterNames 是导出时给的班级名单(未交名单只能从这里来),没给就写「未统计」。
 */
export function buildSummaryCsv(
  task: GradingTask,
  opts: { rosterNames?: readonly string[] } = {},
): string {
  // batch138: 量规元素归一 — null/非对象元素过滤,builder 自身 map 取
  // q.title/q.id 无守卫会 TypeError(batch137 publish 入口同口径,索引对齐)。
  const rubric = (Array.isArray(task.rubric) ? task.rubric : []).filter(
    (q) => q && typeof q === 'object',
  )
  const fullMarkTotal = rubricFullMark(rubric)
  const header = [
    '序号',
    '姓名',
    ...rubric.map((q, i) => `${i + 1}.${q.title}`),
    '总分',
    '缺题数',
    '批语',
  ]

  const rows: string[] = []
  const totals: number[] = []
  const seen = new Set<string>()
  // batch141: papers 容器+元素守卫 — papers:{}/缺键/[null] 时 for-of/
  // paper.studentName TypeError 导出整体崩(getTask 仅 Array.isArray 时归一,
  // 与 rubric/questions 容器守卫 batch134/137/138 同族)。
  const papers = (Array.isArray(task.papers) ? task.papers : []).filter(
    (p) => p && typeof p === 'object',
  )
  for (const paper of papers) {
    // batch133: == null 兼判 undefined — 损坏卷缺 studentName 键时
    // undefined!==null 放行,汇总出无名行计入均分(publish 同口径)。
    if (paper.studentName == null || !paper.ai || seen.has(paper.studentName)) continue
    const total = effectiveTotalScoreForRubric(paper, rubric)
    if (total === null) continue // 分数不完整(缺题未补覆盖) → 与发布同门径跳过
    seen.add(paper.studentName)
    totals.push(total)
    const perQuestion = rubric.map((q) => {
      const s = effectiveQuestionScore(paper, q.id)
      return s === null ? '' : fmtScore(s)
    })
    const missing = rubric.filter((q) => effectiveQuestionScore(paper, q.id) === null).length
    rows.push(
      [
        rows.length + 1,
        paper.studentName,
        ...perQuestion,
        fmtScore(total),
        missing,
        // batch134: 非字符串总评防呆 — 历史损坏 JSON overallComment:42
        // 绕过 saveReview 校验(只拦新写入),.trim() TypeError 导出整体失败。
        (typeof paper.review?.overallComment === 'string'
          ? paper.review.overallComment
          : ''
        ).trim(),
      ]
        .map(csvCell)
        .join(','),
    )
  }

  const avg = totals.length > 0 ? fmtScore(totals.reduce((s, n) => s + n, 0) / totals.length) : null
  const max = totals.length > 0 ? fmtScore(Math.max(...totals)) : null
  const min = totals.length > 0 ? fmtScore(Math.min(...totals)) : null
  const median = medianOf(totals)

  const lines: string[] = [`\uFEFF${header.map(csvCell).join(',')}`, ...rows]
  // 统计块(空一行隔开;分数段按总分/满分比例,满分合计为 0 时不分档)
  lines.push('')
  lines.push([csvCell('统计'), csvCell(`共 ${totals.length} 人`)].join(','))
  lines.push([csvCell('平均分'), csvCell(avg ?? '')].join(','))
  lines.push([csvCell('最高分'), csvCell(max ?? '')].join(','))
  lines.push([csvCell('最低分'), csvCell(min ?? '')].join(','))
  lines.push([csvCell('中位数'), csvCell(median ?? '')].join(','))
  if (isHomeworkTask(task)) {
    lines.push(...homeworkLines(task, opts.rosterNames ?? []))
  } else if (fullMarkTotal > 0) {
    lines.push([csvCell('分数段'), csvCell('人数')].join(','))
    for (const [i, band] of SCORE_BANDS.entries()) {
      // 各段互斥: [band.min, 上一段的 min);最后一段到 0
      const upper = i === 0 ? Number.POSITIVE_INFINITY : (SCORE_BANDS[i - 1]?.min ?? 1)
      const n = totals.filter((s) => {
        const ratio = s / fullMarkTotal
        return ratio >= band.min && ratio < upper
      }).length
      lines.push([csvCell(band.label), csvCell(n)].join(','))
    }
  }
  return `${lines.join('\r\n')}\r\n`
}
