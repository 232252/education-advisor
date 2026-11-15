// =============================================================
// useStudentPrintData — 学生报告打印数据按需加载
// 点击打印时才拉取 grades/exams/config(成绩/考试/科目),
// 操行数据(score/history/profileData)由调用方从既有 hook 透传。
// =============================================================

import { DEFAULT_SUBJECTS } from '@shared/academic-defaults'
import type { EAAStudent, ExamDef, GradeRecord, SubjectDef } from '@shared/types'
import { useCallback, useRef, useState } from 'react'
import { useT } from '../../i18n'
import { getAPI } from '../../lib/ipc-client'
import { toast } from '../../stores/toastStore'

interface StudentPrintData {
  grades: GradeRecord[]
  exams: ExamDef[]
  subjects: SubjectDef[]
}

export function useStudentPrintData(student: EAAStudent) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<StudentPrintData | null>(null)

  // 代际令牌: 关闭浮层/换学生重开后,晚到的旧响应不得写 data/loading
  const reqGenRef = useRef(0)

  const openPrint = useCallback(async () => {
    const gen = ++reqGenRef.current
    setOpen(true)
    setLoading(true)
    try {
      const [gradeRes, examRes, configRes] = await Promise.allSettled([
        getAPI().academic.getGrades(student.name),
        getAPI().academic.listExams(),
        getAPI().academic.getConfig(),
      ])
      if (reqGenRef.current !== gen) return
      const grades =
        gradeRes.status === 'fulfilled' && gradeRes.value.success && gradeRes.value.data
          ? gradeRes.value.data
          : []
      const exams =
        examRes.status === 'fulfilled' && examRes.value.success && examRes.value.data
          ? examRes.value.data
          : []
      const config =
        configRes.status === 'fulfilled' && configRes.value.success ? configRes.value.data : null
      const subjects = config?.subjects?.length ? config.subjects : DEFAULT_SUBJECTS
      // 防呆: Promise.allSettled 永不 reject,catch/toast 原是死代码 —
      // getGrades 失败(信封 false 或 reject)静默降级 grades=[],打印出
      // "无成绩"报告且无提示。关键数据失败 → 可见告警(仍展示已得数据)。
      const gradesFailed = gradeRes.status === 'rejected' || !gradeRes.value.success
      if (gradesFailed) {
        console.error('[Print] load grades failed:', gradeRes)
        toast.error(t('print.loadFailed', '打印数据加载失败'))
      }
      setData({ grades, exams, subjects })
    } catch (err) {
      if (reqGenRef.current !== gen) return
      console.error('[Print] load student report data failed:', err)
      toast.error(t('print.loadFailed', '打印数据加载失败'))
    } finally {
      if (reqGenRef.current === gen) setLoading(false)
    }
  }, [student.name, t])

  const closePrint = useCallback(() => {
    // 作废在途请求: 旧响应晚到不得把数据写回已关闭的浮层
    reqGenRef.current += 1
    setOpen(false)
    setData(null)
    setLoading(false)
  }, [])

  return { open, loading, data, openPrint, closePrint }
}
