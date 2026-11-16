// =============================================================
// useExamPair — 考试对比的选择状态 + 操行分区间数据
// 从 AcademicsTab/Students.AcademicsTab 两处同构内联逻辑收敛而来:
//   useExamPairSelection  默认选最近两场(升序倒数第二与最后一场)
//   useConductEvents      两场考试日期区间内的 EAA 事件(操行分)
// =============================================================

import type { EAAEventRecord, ExamDef } from '@shared/types'
import { useEffect, useState } from 'react'
import { getAPI } from '../lib/ipc-client'

/** 考试 A/B 选择状态;不足两场时不预选(空串) */
export function useExamPairSelection(sortedExams: ExamDef[]) {
  const [examAId, setExamAId] = useState(() =>
    sortedExams.length >= 2 ? sortedExams[sortedExams.length - 2].id : '',
  )
  const [examBId, setExamBId] = useState(() =>
    sortedExams.length >= 2 ? sortedExams[sortedExams.length - 1].id : '',
  )

  // 考试列表晚到(异步加载)时补默认值;已手动选择且仍有效的不覆盖;
  // 选中考试被删除(id 不在列表)时重置为默认,避免残留失效 id 致操行对比静默消失。
  useEffect(() => {
    // batch81: 空列表是异步重载瞬态,不清手动选择(防抖动)。
    if (sortedExams.length === 0) return
    const ids = new Set(sortedExams.map((e) => e.id))
    // batch81: 缩到不足两场(删考试剩 1 场)原早退残留已删 id,选择器空白、
    // 操行对比静默消失。无默认两场可选,失效 id 置 ''(仍有效的保留)。
    if (sortedExams.length < 2) {
      setExamAId((prev) => (prev && ids.has(prev) ? prev : ''))
      setExamBId((prev) => (prev && ids.has(prev) ? prev : ''))
      return
    }
    const defA = sortedExams[sortedExams.length - 2].id
    const defB = sortedExams[sortedExams.length - 1].id
    setExamAId((prev) => (prev && ids.has(prev) ? prev : defA))
    setExamBId((prev) => (prev && ids.has(prev) ? prev : defB))
  }, [sortedExams])

  return { examAId, setExamAId, examBId, setExamBId }
}

/**
 * 两场考试日期区间内的操行事件。
 * 任一场考试不存在(或 id 为空)时返回 null — 与"无操行分数据"同型,
 * 由 metrics 层按 null 跳过操行对比;区间查询失败同样回退 null,不打断对比主流程。
 */
export function useConductEvents(
  exams: ExamDef[],
  examAId: string,
  examBId: string,
  limit: number,
): EAAEventRecord[] | null {
  const [events, setEvents] = useState<EAAEventRecord[] | null>(null)

  useEffect(() => {
    const examA = exams.find((e) => e.id === examAId)
    const examB = exams.find((e) => e.id === examBId)
    if (!examAId || !examBId || !examA?.date || !examB?.date) {
      setEvents(null)
      return
    }
    // 代际防护: 切换考试对后,晚到的旧响应不得覆盖新数据
    let cancelled = false
    void (async () => {
      try {
        // 选择器不限 A/B 先后;区间必须升序,否则 range(start>end) 被拒
        // → 操行对比整列静默消失。ISO 日期串可直接字典序比较。
        const [start, end] =
          examA.date <= examB.date ? [examA.date, examB.date] : [examB.date, examA.date]
        const res = await getAPI().eaa.range(start, end, limit)
        if (!cancelled) setEvents(res.success && res.data ? res.data.events : null)
      } catch (err) {
        console.warn('[useExamPair] eaa.range failed:', err)
        if (!cancelled) setEvents(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [exams, examAId, examBId, limit])

  return events
}
