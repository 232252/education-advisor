// =============================================================
// useClassGradesAnalytics — class-scoped exam catalog, single-exam
// grades, lightweight two-exam comparison, and multi-exam class
// average trend. Reuses academic APIs only (listExams / getConfig /
// getClassGrades). No new IPC.
// =============================================================

import { DEFAULT_SUBJECTS } from '@shared/academic-defaults'
import type { AcademicConfig, EAAStudent, ExamDef, GradeRecord, SubjectDef } from '@shared/types'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useExamPairSelection } from '../../../hooks/useExamPair'
import { useMultiLoader } from '../../../hooks/useMultiLoader'
import {
  computeStudentComparisons,
  sortByDateAsc,
  sortByDateDesc,
  unwrapApiData,
} from '../../../lib/academics'
import { getAPI } from '../../../lib/ipc-client'
import { SUBJECT_FILTER_ALL } from '../../Dashboard/dashboard-lens'
import { buildClassAvgTrend, pickTrendExams } from '../lib/class-avg-trend'
import { EXAM_FILTER_ALL, mergeClassGrades, pickClassExamId } from '../lib/exam-scope'
import { summarizeScoreMovement } from '../lib/grade-movement'

const CATALOG_FALLBACKS = {
  exams: [] as ExamDef[],
  config: null as AcademicConfig | null,
}

const GRADES_FALLBACKS = {
  classGrades: {} as Record<string, GradeRecord[]>,
}

const COMPARE_FALLBACKS = {
  gradesA: {} as Record<string, GradeRecord[]>,
  gradesB: {} as Record<string, GradeRecord[]>,
}

const TREND_FALLBACKS = {
  gradesByExam: {} as Record<string, Record<string, GradeRecord[]>>,
}

async function unwrapExams(): Promise<ExamDef[]> {
  return unwrapApiData(await getAPI().academic.listExams(), [])
}

async function unwrapConfig(): Promise<AcademicConfig | null> {
  return unwrapApiData(await getAPI().academic.getConfig(), null)
}

export function useClassGradesAnalytics({
  enabled = true,
  students,
  classId,
}: {
  enabled?: boolean
  students: EAAStudent[]
  /** 当前班级编号;自动选考试时优先本班考试,避免落在别班同名考试上 */
  classId?: string | null
}) {
  const [examId, setExamId] = useState('')
  const [subjectId, setSubjectId] = useState(SUBJECT_FILTER_ALL)

  const studentNames = useMemo(() => students.map((s) => s.name), [students])
  const namesKey = studentNames.join('\0')

  const catalog = useMultiLoader(
    {
      exams: unwrapExams,
      config: unwrapConfig,
    },
    { enabled, fallbacks: CATALOG_FALLBACKS },
  )

  const exams = catalog.data.exams
  const sortedExams = useMemo(() => sortByDateDesc(exams), [exams])
  const sortedExamsAsc = useMemo(() => sortByDateAsc(exams), [exams])
  const subjects = useMemo<SubjectDef[]>(
    () => (catalog.data.config?.subjects?.length ? catalog.data.config.subjects : DEFAULT_SUBJECTS),
    [catalog.data.config],
  )

  const subjectNameMap = useMemo(() => {
    const m: Record<string, string> = {}
    for (const s of subjects) m[s.id] = s.name
    return m
  }, [subjects])

  useEffect(() => {
    if (!enabled) return
    if (sortedExams.length === 0) {
      if (examId) setExamId('')
      return
    }
    // 「全部考试」是合法选中值,不能被自动选考试重置掉
    const examIdValid = examId === EXAM_FILTER_ALL || sortedExams.some((e) => e.id === examId)
    if (!examId || !examIdValid) {
      // 班内优先:先挑本班最近一场,没有再回落全局最近(否则打开 A 班
      // 会自动选中 B 班的同名考试,整页"无成绩"像数据丢了)
      setExamId(pickClassExamId(sortedExams, classId))
    }
  }, [enabled, sortedExams, examId, classId])

  const gradesEnabled = enabled && examId.length > 0 && studentNames.length > 0
  const examsKey = exams.map((e) => e.id).join(',')
  const gradesLoader = useMultiLoader(
    {
      classGrades: async (): Promise<Record<string, GradeRecord[]>> => {
        // 「全部考试」:逐场拉取后按学生合并,统计/排行按跨考试聚合口径
        if (examId === EXAM_FILTER_ALL) {
          const parts = await Promise.all(
            exams.map(async (exam) => {
              const res = await getAPI().academic.getClassGrades(studentNames, exam.id)
              // batch48: envelope failure must surface (useMultiLoader records errors);
              // silently treating it as {} rendered aggregates from partial data.
              if (!res.success) {
                throw new Error(res.error || `getClassGrades failed: ${exam.id}`)
              }
              return res.data ?? {}
            }),
          )
          return mergeClassGrades(parts)
        }
        const res = await getAPI().academic.getClassGrades(studentNames, examId)
        // batch67: 与「全部考试」分支同口径 — 失败信封 throw 记错,
        // 原静默 {} 让整页显示"无成绩"像数据丢了且 errors 恒空。
        if (!res.success) {
          throw new Error(res.error || `getClassGrades failed: ${examId}`)
        }
        return res.data ?? {}
      },
    },
    { enabled: gradesEnabled, deps: [examId, namesKey, examsKey], fallbacks: GRADES_FALLBACKS },
  )

  const { examAId, setExamAId, examBId, setExamBId } = useExamPairSelection(sortedExamsAsc)
  const compareEnabled =
    enabled &&
    examAId.length > 0 &&
    examBId.length > 0 &&
    examAId !== examBId &&
    studentNames.length > 0

  const compareLoader = useMultiLoader(
    {
      gradesA: async (): Promise<Record<string, GradeRecord[]>> => {
        const res = await getAPI().academic.getClassGrades(studentNames, examAId)
        // batch67: 失败信封 throw 记错(与全部考试分支同口径)
        if (!res.success) {
          throw new Error(res.error || `getClassGrades failed: ${examAId}`)
        }
        return res.data ?? {}
      },
      gradesB: async (): Promise<Record<string, GradeRecord[]>> => {
        const res = await getAPI().academic.getClassGrades(studentNames, examBId)
        if (!res.success) {
          throw new Error(res.error || `getClassGrades failed: ${examBId}`)
        }
        return res.data ?? {}
      },
    },
    {
      enabled: compareEnabled,
      deps: [examAId, examBId, namesKey],
      fallbacks: COMPARE_FALLBACKS,
    },
  )

  const trendExams = useMemo(() => (examId ? pickTrendExams(exams, examId) : []), [exams, examId])
  const trendExamIdsKey = trendExams.map((e) => e.id).join(',')
  const trendEnabled = enabled && trendExams.length >= 2 && studentNames.length > 0

  const trendLoader = useMultiLoader(
    {
      gradesByExam: async (): Promise<Record<string, Record<string, GradeRecord[]>>> => {
        const entries = await Promise.all(
          trendExams.map(async (exam) => {
            const res = await getAPI().academic.getClassGrades(studentNames, exam.id)
            // batch67: 失败信封 throw 记错(与全部考试分支同口径)
            if (!res.success) {
              throw new Error(res.error || `getClassGrades failed: ${exam.id}`)
            }
            return [exam.id, res.data ?? {}] as const
          }),
        )
        return Object.fromEntries(entries)
      },
    },
    {
      enabled: trendEnabled,
      deps: [trendExamIdsKey, namesKey],
      fallbacks: TREND_FALLBACKS,
    },
  )

  const trendPoints = useMemo(
    () => buildClassAvgTrend(trendExams, trendLoader.data.gradesByExam, subjectId),
    [trendExams, trendLoader.data.gradesByExam, subjectId],
  )

  const studentComparisons = useMemo(() => {
    if (!compareEnabled) return []
    return computeStudentComparisons(
      compareLoader.data.gradesA,
      compareLoader.data.gradesB,
      null,
      studentNames,
      subjectNameMap,
    )
  }, [
    compareEnabled,
    compareLoader.data.gradesA,
    compareLoader.data.gradesB,
    studentNames,
    subjectNameMap,
  ])

  const movement = useMemo(() => summarizeScoreMovement(studentComparisons), [studentComparisons])

  const catalogReady = catalog.readyKeys.has('exams') && catalog.readyKeys.has('config')
  const gradesReady =
    !gradesEnabled ||
    gradesLoader.readyKeys.has('classGrades') ||
    Boolean(gradesLoader.errors.classGrades)
  const compareReady =
    !compareEnabled ||
    (compareLoader.readyKeys.has('gradesA') && compareLoader.readyKeys.has('gradesB')) ||
    Boolean(compareLoader.errors.gradesA || compareLoader.errors.gradesB)
  const trendReady =
    !trendEnabled ||
    trendLoader.readyKeys.has('gradesByExam') ||
    Boolean(trendLoader.errors.gradesByExam)

  const selectedExam = useMemo(
    () => sortedExams.find((e) => e.id === examId) ?? null,
    [sortedExams, examId],
  )

  const catalogReload = catalog.reload
  const gradesReload = gradesLoader.reload
  const compareReload = compareLoader.reload
  const trendReload = trendLoader.reload
  const reload = useCallback(() => {
    catalogReload()
    gradesReload()
    compareReload()
    trendReload()
  }, [catalogReload, gradesReload, compareReload, trendReload])

  return {
    exams: sortedExams,
    subjects,
    examId,
    setExamId,
    subjectId,
    setSubjectId,
    selectedExam,
    classGrades: gradesLoader.data.classGrades,
    examAId,
    setExamAId,
    examBId,
    setExamBId,
    studentComparisons,
    movement,
    canCompare: compareEnabled,
    trendPoints,
    trendReady,
    catalogReady,
    gradesReady,
    compareReady,
    catalogLoading: catalog.loading,
    gradesLoading: gradesLoader.loading,
    compareLoading: compareLoader.loading,
    errors: {
      ...catalog.errors,
      ...gradesLoader.errors,
      ...compareLoader.errors,
      ...trendLoader.errors,
    },
    reload,
  }
}
