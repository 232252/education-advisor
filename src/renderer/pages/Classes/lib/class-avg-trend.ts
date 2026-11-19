// =============================================================
// class-avg-trend — multi-exam class average series (percent-normalized)
// Same score/fullMark → percent口径 as Dashboard computeStudentGradeRows.
// =============================================================

import { isTotalSubjectId } from '@shared/academic-totals'
import type { ExamDef, GradeRecord } from '@shared/types'
import { meanPct, meanRaw, sortByDateAsc } from '../../../lib/academics'
import { SUBJECT_FILTER_ALL } from '../../Dashboard/dashboard-lens'

export interface ClassAvgTrendPoint {
  examId: string
  examName: string
  date: string
  /** Class average: percent when subject=all, raw when single subject */
  average: number | null
  /** Students with at least one numeric score in scope */
  recordedCount: number
}

const TREND_RECENT_N = 8

/** Pick exams for the trend: same semester as anchor when ≥2; else recent N. */
export function pickTrendExams(exams: ExamDef[], anchorExamId: string): ExamDef[] {
  if (exams.length === 0) return []
  const anchor = exams.find((e) => e.id === anchorExamId)
  const semester = anchor?.semester?.trim()
  let pool = exams
  if (semester) {
    // batch141: 比较两侧统一 trim — 原 anchor 取 trim 但过滤用未 trim 的
    // e.semester,anchor 学期带空白时 same 集不含自身 → 趋势图静默排除
    // 当前选中考试;反向则 same 只剩 anchor 退化跨学期混排。
    const same = exams.filter((e) => (e.semester ?? '').trim() === semester)
    if (same.length >= 2) pool = same
  }
  const asc = sortByDateAsc(pool)
  if (asc.length <= TREND_RECENT_N) return asc
  return asc.slice(asc.length - TREND_RECENT_N)
}

/**
 * Compute one class-average point for an exam.
 * gradesByStudent = getClassGrades result for that exam.
 */
export function computeExamClassAverage(
  gradesByStudent: Record<string, GradeRecord[]>,
  subjectId: string,
): { average: number | null; recordedCount: number } {
  const perStudent: number[] = []
  for (const grades of Object.values(gradesByStudent)) {
    // batch90: 全科口径排除总分记录(与仪表盘 scopedRecords 同口径) —
    // 总分与单科混在一起等权平均会把班级均分拉向加权值,趋势图失真。
    const scoped =
      subjectId === SUBJECT_FILTER_ALL
        ? grades.filter((g) => !isTotalSubjectId(g.subjectId))
        : grades.filter((g) => g.subjectId === subjectId)
    const v = subjectId === SUBJECT_FILTER_ALL ? meanPct(scoped) : meanRaw(scoped)
    if (v != null) perStudent.push(v)
  }
  if (perStudent.length === 0) return { average: null, recordedCount: 0 }
  const average = perStudent.reduce((a, b) => a + b, 0) / perStudent.length
  return { average, recordedCount: perStudent.length }
}

/** Build trend points in date ascending order. */
export function buildClassAvgTrend(
  exams: ExamDef[],
  gradesByExam: Record<string, Record<string, GradeRecord[]>>,
  subjectId: string,
): ClassAvgTrendPoint[] {
  return exams.map((exam) => {
    const { average, recordedCount } = computeExamClassAverage(
      gradesByExam[exam.id] ?? {},
      subjectId,
    )
    return {
      examId: exam.id,
      examName: exam.name,
      date: exam.date,
      average: average != null ? Math.round(average * 10) / 10 : null,
      recordedCount,
    }
  })
}

/** Points that have data (for empty-state: need ≥2). */
export function trendPointsWithData(points: ClassAvgTrendPoint[]): ClassAvgTrendPoint[] {
  return points.filter((p) => p.average != null)
}
