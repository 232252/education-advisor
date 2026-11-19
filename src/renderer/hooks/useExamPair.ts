// =============================================================
// useExamPair — 考试对比的选择状态 + 操行分区间数据
// 从 AcademicsTab/Students.AcademicsTab 两处同构内联逻辑收敛而来:
//   useExamPairSelection  默认选最近两场(升序倒数第二与最后一场)
//   useConductEvents      两场考试日期区间内的 EAA 事件(操行分)
// =============================================================

import type { EAAEventRecord, ExamDef } from '@shared/types'
import { useEffect, useRef, useState } from 'react'
import { getAPI } from '../lib/ipc-client'

/** 考试 A/B 选择状态;不足两场时不预选(空串) */
export function useExamPairSelection(sortedExams: ExamDef[]) {
  const [examAId, setExamAId] = useState(() =>
    sortedExams.length >= 2 ? sortedExams[sortedExams.length - 2].id : '',
  )
  const [examBId, setExamBId] = useState(() =>
    sortedExams.length >= 2 ? sortedExams[sortedExams.length - 1].id : '',
  )
  // batch115: 渲染期同步追踪当前选择 — effect 里据此算碰撞落点,
  // updater 保持纯函数(StrictMode 双调用安全)。
  const aRef = useRef(examAId)
  const bRef = useRef(examBId)
  aRef.current = examAId
  bRef.current = examBId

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
    // batch115: 删末场后 B 失效回落 defB 可能与保留的 A 碰撞(A===B 自己比自己
    // 静默归零)。先算 B 的落点,A 失效或与新 B 相同时回落 defA;defA 仍碰撞
    // (两场列表 A 保留=defB)则取另一场。
    const prevA = aRef.current
    const prevB = bRef.current
    const aValid = !!prevA && ids.has(prevA)
    const bValid = !!prevB && ids.has(prevB)
    // batch115: 仅在「有失效 id 自动回落」时消除碰撞 — 教师手动把 B 设成
    // 与 A 相同是无效组合契约(useCompareData 早退+loading 复位),不得纠正。
    if (aValid && bValid) return
    const nextB = bValid ? prevB : defB
    let nextA: string
    if (aValid && prevA !== nextB) {
      nextA = prevA
    } else if (defA !== nextB) {
      nextA = defA
    } else {
      nextA = sortedExams.find((e) => e.id !== nextB)?.id ?? ''
    }
    setExamAId(nextA)
    setExamBId(nextB)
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
  const examA = exams.find((e) => e.id === examAId)
  const examB = exams.find((e) => e.id === examBId)
  const dateA = examA?.date
  const dateB = examB?.date
  // batch120: 副作用只依赖「区间键」而非 exams 数组身份 — 调用方每渲染
  // 传新数组(如 useCompareData 的原始 exams prop)时,原 [exams,...] 依赖
  // 使每次 setEvents 触发的重渲染都重拉 range,清旧 null→数据→null 死循环。
  const rangeKey =
    examAId && examBId && dateA && dateB
      ? dateA <= dateB
        ? `${dateA}\0${dateB}\0${limit}`
        : `${dateB}\0${dateA}\0${limit}`
      : ''
  const prevKeyRef = useRef(rangeKey)
  // batch138: 按键缓存 — 原 prevKeyRef 只控制 setEvents(null),eaa.range
  // 在 effect 体内无条件发起,StrictMode 双挂载/键 A→B→A 往返每次重发
  // 5000 条查询。缓存命中直接复用,仅未命中键发起拉取。
  const cacheRef = useRef(new Map<string, EAAEventRecord[] | null>())
  const inflightRef = useRef(new Set<string>())
  // batch139: 当前活跃键 ref — resolve 时按此判定是否 setEvents,而非闭包
  // cancelled。原闭包 cancelled 在切走时置 true,切回同键 inflight 命中早退
  // 不重发,原始闭包 resolve 时 cancelled=true 跳过 setEvents → 数据永停 null。
  const activeKeyRef = useRef(rangeKey)

  useEffect(() => {
    activeKeyRef.current = rangeKey
    if (!rangeKey) {
      prevKeyRef.current = ''
      setEvents(null)
      return
    }
    // batch120: 切换先清旧 — 代际守卫只防晚到覆盖,不防在途展示。
    if (prevKeyRef.current !== rangeKey) {
      prevKeyRef.current = rangeKey
      setEvents(null)
    }
    // batch138: 缓存命中直接复用,不重发查询
    const cache = cacheRef.current
    if (cache.has(rangeKey)) {
      setEvents(cache.get(rangeKey) ?? null)
      return
    }
    // 同键在途(StrictMode 双挂载/切回)不重复发起 — 原始请求 resolve 时
    // 按 activeKeyRef 判定,切回本键后数据仍会呈现(batch139)。
    if (inflightRef.current.has(rangeKey)) return
    inflightRef.current.add(rangeKey)
    const [start, end] = rangeKey.split('\0')
    void (async () => {
      try {
        // 选择器不限 A/B 先后;区间必须升序,否则 range(start>end) 被拒
        // → 操行对比整列静默消失。ISO 日期串可直接字典序比较。
        const res = await getAPI().eaa.range(start, end, limit)
        const data = res.success && res.data ? res.data.events : null
        // batch140: 仅 success:true 才写缓存 — success:false(EAA 瞬时错误)
        // 与"真无数据"不区分原无条件 cache.set,键往返命中缓存永不重试,
        // 操行对比整列静默消失(catch 路径反而不缓存,口径不一致)。
        if (res.success) cache.set(rangeKey, data)
        // batch139: 仅当本键仍是活跃键才呈现 — 切走后晚到响应不覆盖新键,
        // 切回本键后活跃键匹配,数据正常呈现(不依赖闭包 cancelled)。
        if (activeKeyRef.current === rangeKey) setEvents(data)
      } catch (err) {
        console.warn('[useExamPair] eaa.range failed:', err)
        if (activeKeyRef.current === rangeKey) setEvents(null)
      } finally {
        inflightRef.current.delete(rangeKey)
      }
    })()
  }, [rangeKey, limit])

  return events
}
