// =============================================================
// 成绩录入纯函数 — 分数/记录变换、AI 文本解析 (零副作用,可单测)
//
// 从 GradeEntryTab 原样提取的纯逻辑,设计原则沿用 exam-comparison.ts:
//   - 不修改输入数组/对象
//   - 缺失数据回退空串/空对象,由 UI 层决定展示
//   - AI 解析失败返回结构化原因,不直接触发 toast/setState
// =============================================================

import type { EAAStudent, GradeRecord, SubjectDef } from '@shared/types'
import { tr } from '../../../i18n'

/** 录入单元格值: 字符串便于受控输入,空串 = 未录入 */
export interface ScoreEntry {
  score: string
  rank: string
}

/** AI 解析结果: format = 未找到 JSON 数组;json = JSON 解析报错 */
export type AIParseResult =
  | { ok: true; scores: Record<string, ScoreEntry>; matched: number; unmatched: string[] }
  | { ok: false; reason: 'format' | 'json' }

/** GradeRecord → 录入单元格 (score/classRank 缺失时回退空串) */
export function gradeToEntry(g: GradeRecord): ScoreEntry {
  return {
    score: g.score != null ? String(g.score) : '',
    rank: g.classRank != null ? String(g.classRank) : '',
  }
}

/** 单科模式: 从已有成绩构建 学生名 → 单元格 映射 (指定考试+科目) */
export function buildSingleScores(
  grades: GradeRecord[],
  examId: string,
  subjectId: string,
): Record<string, ScoreEntry> {
  const scores: Record<string, ScoreEntry> = {}
  for (const g of grades) {
    if (g.examId === examId && g.subjectId === subjectId) {
      // grades 可能只包含当前学生, 其他学生的需要通过 getClassGrades 补充加载
      scores[g.studentName] = gradeToEntry(g)
    }
  }
  return scores
}

/** 全科模式: 从已有成绩构建 科目ID → 单元格 映射 (指定考试+学生) */
export function buildAllScores(
  grades: GradeRecord[],
  examId: string,
  studentName: string,
): Record<string, ScoreEntry> {
  const scores: Record<string, ScoreEntry> = {}
  for (const g of grades) {
    if (g.examId === examId && g.studentName === studentName) {
      scores[g.subjectId] = gradeToEntry(g)
    }
  }
  return scores
}

/**
 * 服务端数据合并进录入表,保护教师在途编辑(脏单元格):
 * - 当前与基线不同的字段 = 教师改过,保留当前值;
 * - 无基线的单元格 = 教师本地新输入(服务端从未有过),整体保留;
 * - 与基线相同的字段 = 未动过,接受服务端新值。
 * 基线 = 上次回填/加载写入的值,由调用方维护。
 */
export function mergeKeepingDirty(
  prev: Record<string, ScoreEntry>,
  incoming: Record<string, ScoreEntry>,
  baseline: Record<string, ScoreEntry>,
): Record<string, ScoreEntry> {
  const out: Record<string, ScoreEntry> = { ...prev }
  for (const [key, next] of Object.entries(incoming)) {
    const cur = prev[key]
    if (!cur) {
      out[key] = next
      continue
    }
    const base = baseline[key]
    if (!base) {
      // 本地新输入(尚无服务端基线): 不得被回填覆盖
      continue
    }
    out[key] = {
      score: cur.score !== base.score ? cur.score : next.score,
      rank: cur.rank !== base.rank ? cur.rank : next.rank,
    }
  }
  return out
}

/** 从 getClassGrades 返回值构建 学生名 → 单元格 映射 (取每个学生首条记录) */
export function buildScoresFromClassGrades(
  classGrades: Record<string, GradeRecord[]>,
): Record<string, ScoreEntry> {
  const scores: Record<string, ScoreEntry> = {}
  for (const [name, gradeList] of Object.entries(classGrades)) {
    const g = gradeList?.[0]
    if (g) {
      scores[name] = gradeToEntry(g)
    }
  }
  return scores
}

/** 过滤未删除学生并按姓名排序 (filter 产生新数组,不修改输入) */
export function getActiveStudentsSorted(students: EAAStudent[]): EAAStudent[] {
  return students
    .filter((s) => s.status !== 'Deleted')
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

/** 过滤未删除学生的姓名列表 */
export function getActiveStudentNames(students: EAAStudent[]): string[] {
  return students.filter((s) => s.status !== 'Deleted').map((s) => s.name)
}

/** AI 智能解析 system prompt (学生名单内嵌,只解析名单内学生) */
export function buildAIGradeSystemPrompt(studentNames: string[]): string {
  return `你是一个成绩录入助手。用户会粘贴成绩文本,请将其解析为JSON数组。
格式要求: [{"name":"学生姓名","score":分数,"rank":排名可选}]
学生名单(只解析这些学生): ${studentNames.join('、')}
规则:
1. name 必须与学生名单中的姓名完全一致(逐字相同);名单外的姓名原样返回,不要猜测近似匹配
2. score 必须是数字
3. rank 如果文本中有则填数字,没有则不填
4. 只返回JSON数组,不要任何其他文字、不要markdown代码块标记`
}

/**
 * 从 AI 流式全量文本中提取 JSON 数组并匹配学生姓名。
 * - 未匹配到 JSON 数组 → { ok: false, reason: 'format' }
 * - JSON.parse 抛错 → { ok: false, reason: 'json' }
 * - 成功 → 匹配到的 学生名 → 单元格 映射 + 匹配数 + 未匹配姓名清单
 *   (精确匹配:双向子串模糊匹配会把「张三」错配到「张三丰」,整表粘贴时
 *    把别人的分写到错的学生头上 — 幽灵成绩的主要来源之一,已禁用)
 */
export function parseAIGradesText(fullText: string, studentNames: string[]): AIParseResult {
  const jsonMatch = fullText.match(/\[[\s\S]*\]/)
  if (!jsonMatch) {
    return { ok: false, reason: 'format' }
  }
  try {
    const parsed = JSON.parse(jsonMatch[0]) as Array<{
      name: string
      score?: number
      rank?: number
    }>
    const scores: Record<string, ScoreEntry> = {}
    let matched = 0
    const unmatched: string[] = []
    const roster = new Set(studentNames)
    for (const item of parsed) {
      if (!item.name || item.score == null) continue
      if (!roster.has(item.name)) {
        unmatched.push(item.name)
        continue
      }
      scores[item.name] = {
        score: String(item.score),
        rank: item.rank != null ? String(item.rank) : '',
      }
      matched++
    }
    return { ok: true, scores, matched, unmatched }
  } catch {
    return { ok: false, reason: 'json' }
  }
}

/** 十进制分数文本(可带正负号/小数);0x10、1e3、abc 都不是分数 */
const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/

/**
 * 严格解析录入分数: 空串=未录入(调用方先过滤);0 是合法分数。
 * 旧版 parseFloat(v)||null 会把 0 分与非数字都静默存成缺考(null)。
 */
function parseEntryScore(raw: string, label: string): number {
  const t = raw.trim()
  if (!DECIMAL_RE.test(t)) {
    throw new Error(tr('page.academics.toast.invalidScore', { label, raw }))
  }
  return Number(t)
}

/** 严格解析排名: 空串=不填;必须为正整数(旧版静默丢弃非法排名) */
function parseEntryRank(raw: string, label: string): number | undefined {
  const t = raw.trim()
  if (t === '') return undefined
  if (!/^\d+$/.test(t) || Number(t) < 1) {
    throw new Error(tr('page.academics.toast.invalidRank', { label, raw }))
  }
  return Number(t)
}

/**
 * 单科模式: 构建待保存记录 (examId 为占位空串,由调用方解析考试后统一填充)。
 * 只保留分数非空的条目;非法分数/排名抛错,由调用方提示教师。
 */
export function buildSingleSaveRecords(
  singleScores: Record<string, ScoreEntry>,
  subjectId: string,
  subject: SubjectDef,
): Array<Omit<GradeRecord, 'updatedAt'>> {
  return Object.entries(singleScores)
    .filter(([, v]) => v.score.trim() !== '')
    .map(([name, v]) => ({
      examId: '', // 占位,下面填充
      subjectId,
      studentName: name,
      score: parseEntryScore(v.score, name),
      fullMark: subject.fullMark,
      classRank: parseEntryRank(v.rank, name),
    }))
}

/**
 * 全科模式: 构建待保存记录 (examId 为占位空串,由调用方解析考试后统一填充)。
 * 科目缺失时满分回退 100。
 */
export function buildAllSaveRecords(
  allScores: Record<string, ScoreEntry>,
  studentName: string,
  subjectMap: Record<string, SubjectDef>,
): Array<Omit<GradeRecord, 'updatedAt'>> {
  return Object.entries(allScores)
    .filter(([, v]) => v.score.trim() !== '')
    .map(([subjectId, v]) => {
      const subject = subjectMap[subjectId]
      return {
        examId: '', // 占位,下面填充
        subjectId,
        studentName,
        score: parseEntryScore(v.score, subjectId),
        fullMark: subject?.fullMark ?? 100,
        classRank: parseEntryRank(v.rank, subjectId),
      }
    })
}
