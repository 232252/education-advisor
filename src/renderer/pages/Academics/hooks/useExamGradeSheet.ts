// =============================================================
// useExamGradeSheet — 班级成绩单打印数据 hook
// 点击某场考试的"打印成绩单"时,批量拉取该考试全班成绩
// 并构建行数据(总分/排名)与科目统计。
// =============================================================

import type { EAAStudent, ExamDef, GradeRecord, SubjectDef } from '@shared/types'
import { useCallback, useRef, useState } from 'react'
import {
  buildGradeSheetRows,
  computeSubjectStats,
  type GradeSheetRow,
  type SubjectStat,
} from '../../../components/print/grade-sheet'
import { useT } from '../../../i18n'
import { mergeExamSubjects } from '../../../lib/academics'
import { getAPI } from '../../../lib/ipc-client'
import { toast } from '../../../stores/toastStore'

interface ExamGradeSheetData {
  exam: ExamDef
  /** 目录 ∪ 本场考试科目(目录外科目补齐后),供成绩单建列 */
  subjects: SubjectDef[]
  rows: GradeSheetRow[]
  subjectStats: SubjectStat[]
}

export function useExamGradeSheet(
  students: Pick<EAAStudent, 'name' | 'class_id'>[],
  /** 科目目录(config 或默认);考试科目不在目录时自动补齐 */
  catalogSubjects: SubjectDef[] = [],
) {
  const { t } = useT()
  const [sheet, setSheet] = useState<ExamGradeSheetData | null>(null)
  const [loading, setLoading] = useState(false)
  // batch83: 请求代际 — 连点两场打印慢旧响应不得覆盖新 sheet;
  // closeSheet 递增使晚到响应不得复活已关闭预览(同 useStudentPrintData)。
  const reqGenRef = useRef(0)

  const printSheet = useCallback(
    async (exam: ExamDef) => {
      const gen = ++reqGenRef.current
      setLoading(true)
      try {
        const names = students.map((s) => s.name)
        let gradesByStudent: Record<string, GradeRecord[]> = {}
        if (names.length > 0) {
          const res = await getAPI().academic.getClassGrades(names, exam.id)
          if (gen !== reqGenRef.current) return
          if (res.success && res.data) {
            gradesByStudent = res.data
          } else {
            // 防呆: 失败信封(不 reject)原静默按空成绩处理,弹出全空成绩单
            // 无提示误导打印件。失败 → 可见告警。
            console.error('[Print] load grade sheet failed:', res)
            toast.error(t('print.loadFailed', '打印数据加载失败'))
            // batch100: 告警后必须终止 — 原继续 setSheet 弹全空成绩单可被
            // 打印(教师拿到全空打印件误以为全班缺考)。
            return
          }
        }
        if (gen !== reqGenRef.current) return
        const rows = buildGradeSheetRows(students, gradesByStudent, exam.subjects)
        const subjectStats = computeSubjectStats(rows, exam.subjects)
        // AI 导入的考试常带目录外科目(如「通用技术」),不补齐则预览表科目列整列消失
        const sheetSubjects = mergeExamSubjects(
          catalogSubjects,
          [exam],
          Object.values(gradesByStudent).flat(),
        )
        if (gen !== reqGenRef.current) return
        setSheet({ exam, subjects: sheetSubjects, rows, subjectStats })
      } catch (err) {
        if (gen !== reqGenRef.current) return
        console.error('[Print] load grade sheet failed:', err)
        toast.error(t('print.loadFailed', '打印数据加载失败'))
      } finally {
        if (gen === reqGenRef.current) setLoading(false)
      }
    },
    [students, catalogSubjects, t],
  )

  const closeSheet = useCallback(() => {
    // batch83: 递增代际 — 在途请求晚到不得复活已关闭预览
    reqGenRef.current++
    setSheet(null)
  }, [])

  return { sheet, loading, printSheet, closeSheet }
}
