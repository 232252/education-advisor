// =============================================================
// useGradingData — 批改页数据/操作 hook
// 列表 + 详情 + 各 mutation;统一拆 GradingResult 信封,
// 失败消息进 errorMsg(页面顶部反馈条),成功后刷新列表与详情。
// 一键全包(autopilot)的回执原样交给弹层;批完汇报到了自动刷新(ADR 0021)。
// =============================================================

import type {
  GradingAutopilotRequest,
  GradingRosterEntry,
  ImportPaperBatch,
} from '@shared/api/grading'
import type {
  GradingStrategy,
  GradingStrictness,
  GradingTask,
  GradingTaskKind,
  GradingTaskStatus,
  RubricQuestion,
  TeacherReview,
} from '@shared/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import { tr, useT } from '../../../i18n'
import type { AutopilotRunResult } from '../../../lib/grading-completion-text'
import { errText, getAPI } from '../../../lib/ipc-client'
import { useGradingCompletionStore } from '../../../stores/gradingCompletionStore'

/** 一键全包的调用结果(类型与回执文字放在一起, 见 grading-completion-text) */
export type { AutopilotRunResult }

export interface RubricInput {
  name: string
  semester: string
  examDate?: string
  classId?: string
  className?: string
  subjectId?: string
  /** 批改口径(给分松紧);缺省 normal */
  gradingMode?: GradingStrictness
  /** 批改模式(流程档位);缺省 standard(日常作业缺省 fast) */
  gradingStrategy?: GradingStrategy
  /** 任务类型;缺省 exam */
  kind?: GradingTaskKind
  /** 日常作业的作业要求 */
  homeworkBrief?: string
}

export function useGradingData() {
  const { t } = useT()
  const [tasks, setTasks] = useState<GradingTask[]>([])
  const [loading, setLoading] = useState(true)
  // 列表成功拿到过(通知点开的 ?task_id= 定位要等它; 拉取失败的空列表不算)
  const [listReady, setListReady] = useState(false)
  const [detail, setDetail] = useState<GradingTask | null>(null)
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const detailIdRef = useRef<string | null>(null)

  // batch142: WebUI 断连时 invoke 立即 reject — 原无 catch,loading/busy
  // 永真(骨架屏永挂/整页按钮禁用)且无任何提示。统一 try/catch/finally。
  /** silent: 后台刷新不回到骨架屏(批完汇报触发的刷新用) */
  const loadTasks = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const r = await getAPI().grading.listTasks()
      if (r.success && r.data) {
        setTasks(r.data)
        setListReady(true)
      } else {
        setErrorMsg(r.error ?? 'grading.listTasks failed')
      }
    } catch (err) {
      setErrorMsg(errText(err))
    } finally {
      setLoading(false)
    }
  }, [])

  const reloadDetail = useCallback(async (id: string | null) => {
    if (!id) {
      setDetail(null)
      return
    }
    try {
      const r = await getAPI().grading.getTask(id)
      // 竞态守卫: 快切 A→B 时 A 的迟到响应不得覆盖 B 详情/回写 ref
      if (detailIdRef.current !== id) return
      if (r.success && r.data) {
        setDetail(r.data)
        detailIdRef.current = r.data.id
      } else {
        setErrorMsg(r.error ?? 'grading.getTask failed')
      }
    } catch (err) {
      if (detailIdRef.current !== id) return
      setErrorMsg(errText(err))
    }
  }, [])

  useEffect(() => {
    loadTasks()
  }, [loadTasks])

  // 批完汇报到了: 任务状态已经变了(批改中 → 待复核/已发布), 静默刷新列表与当前详情。
  // 汇报由全局挂载的通知监听记进 store, 这个页面没开着也不会漏掉状态本身。
  useEffect(
    () =>
      useGradingCompletionStore.subscribe((s, prev) => {
        if (s.completions === prev.completions) return
        void loadTasks(true)
        if (detailIdRef.current) void reloadDetail(detailIdRef.current)
      }),
    [loadTasks, reloadDetail],
  )

  const selectTask = useCallback(
    (id: string | null) => {
      detailIdRef.current = id
      setDetail(null)
      if (id) void reloadDetail(id)
    },
    [reloadDetail],
  )

  /** 统一 mutation 包装: 拆信封 → 失败/成功反馈 → 刷新 */
  const runMutation = useCallback(
    async (fn: () => Promise<{ success: boolean; error?: string }>, okNotice?: string) => {
      setBusy(true)
      setErrorMsg(null)
      try {
        const r = await fn()
        if (!r.success) {
          setErrorMsg(r.error ?? t('page.grading.error.mutationFailed', '操作失败'))
          return false
        }
        setNotice(okNotice ?? null)
        await loadTasks()
        if (detailIdRef.current) await reloadDetail(detailIdRef.current)
        return true
      } catch (err) {
        setErrorMsg(errText(err))
        return false
      } finally {
        setBusy(false)
      }
    },
    [loadTasks, reloadDetail, t],
  )

  /**
   * 一键全包(建任务 → 评分标准 → 导入 → 认人 → 开批)。回执原样交给弹层, 不进 errorMsg ——
   * 弹层盖在反馈条上面, 错误要显示在弹层里。只要调用过就刷新列表: 新建的任务要出现在列表里。
   */
  const autopilot = useCallback(
    async (input: GradingAutopilotRequest): Promise<AutopilotRunResult> => {
      setBusy(true)
      setErrorMsg(null)
      try {
        const r = await getAPI().grading.autopilot(input)
        if (!r.success || !r.data) {
          return {
            status: 'failed',
            error: r.error ?? t('page.grading.error.mutationFailed', '操作失败'),
          }
        }
        await loadTasks(true)
        return { status: 'outcome', outcome: r.data }
      } catch (err) {
        return { status: 'failed', error: errText(err) }
      } finally {
        setBusy(false)
      }
    },
    [loadTasks, t],
  )

  const createTask = useCallback(
    async (input: RubricInput & { rubric: unknown[] }) =>
      runMutation(() => getAPI().grading.createTask(input)),
    [runMutation],
  )

  const updateTask = useCallback(
    async (taskId: string, patch: Record<string, unknown>) =>
      runMutation(() => getAPI().grading.updateTask(taskId, patch)),
    [runMutation],
  )

  /**
   * 日常作业换标准重批: 清掉已有批改结果与复核,任务回到就绪。
   * 与 updateTask({ rubric }) 分开 —— 后者在复核态会被「量规锁定」拒绝。
   */
  const replaceRubric = useCallback(
    async (taskId: string, rubric: RubricQuestion[]) =>
      runMutation(
        () => getAPI().grading.replaceRubric(taskId, rubric),
        t('page.grading.rubric.replacedNotice', '评分标准已保存，任务回到「就绪」，可以重新批改'),
      ),
    [runMutation, t],
  )

  const deleteTask = useCallback(
    async (taskId: string) => {
      const ok = await runMutation(() => getAPI().grading.deleteTask(taskId))
      if (ok && detailIdRef.current === taskId) selectTask(null)
      return ok
    },
    [runMutation, selectTask],
  )

  const importPapers = useCallback(
    async (taskId: string, batches: ImportPaperBatch[]) =>
      runMutation(() => getAPI().grading.importPapers(taskId, batches)),
    [runMutation],
  )

  const assignPaper = useCallback(
    async (taskId: string, paperId: string, studentName: string | null) =>
      runMutation(() => getAPI().grading.assignPaper(taskId, paperId, studentName)),
    [runMutation],
  )

  const removePaper = useCallback(
    async (taskId: string, paperId: string) =>
      runMutation(() => getAPI().grading.removePaper(taskId, paperId)),
    [runMutation],
  )

  const mergePapers = useCallback(
    async (taskId: string, anchorId: string, sourceId: string) =>
      runMutation(
        () => getAPI().grading.mergePapers(taskId, anchorId, sourceId),
        t('page.grading.papers.mergedNotice', '续页已并入该生试卷'),
      ),
    [runMutation, t],
  )

  const setStatus = useCallback(
    async (taskId: string, status: GradingTaskStatus) =>
      runMutation(() => getAPI().grading.setStatus(taskId, status)),
    [runMutation],
  )

  /** 刷新列表与当前详情(批改作业 done 事件后由进度订阅调用) */
  const refresh = useCallback(async () => {
    await loadTasks()
    if (detailIdRef.current) await reloadDetail(detailIdRef.current)
  }, [loadTasks, reloadDetail])

  /** 启动 AI 批改(异步作业: 这里只负责启动反馈,进度走 onProgress 订阅) */
  const runGrading = useCallback(
    async (taskId: string, roster?: GradingRosterEntry[]) => {
      setBusy(true)
      setErrorMsg(null)
      try {
        const r = await getAPI().grading.run(taskId, roster)
        if (!r.success) {
          setErrorMsg(r.error ?? t('page.grading.error.mutationFailed', '操作失败'))
          return false
        }
        await refresh()
        return true
      } catch (err) {
        setErrorMsg(errText(err))
        return false
      } finally {
        setBusy(false)
      }
    },
    [refresh, t],
  )

  /** 重改指定试卷(覆盖上次 AI 结果与复核;进度走 onProgress 订阅) */
  const regradePapers = useCallback(
    async (taskId: string, paperIds: string[]) => {
      setBusy(true)
      setErrorMsg(null)
      try {
        const r = await getAPI().grading.regrade(taskId, paperIds)
        if (!r.success) {
          setErrorMsg(r.error ?? t('page.grading.error.mutationFailed', '操作失败'))
          return false
        }
        await refresh()
        return true
      } catch (err) {
        setErrorMsg(errText(err))
        return false
      } finally {
        setBusy(false)
      }
    },
    [refresh, t],
  )

  const identifyPapers = useCallback(
    async (taskId: string, roster: GradingRosterEntry[]) => {
      setBusy(true)
      setErrorMsg(null)
      try {
        const r = await getAPI().grading.identifyPapers(taskId, roster)
        if (!r.success) {
          setErrorMsg(r.error ?? t('page.grading.error.mutationFailed', '操作失败'))
          return false
        }
        const assigned = r.data?.assigned ?? 0
        const unresolved = r.data?.unresolved ?? 0
        const merged = r.data?.merged ?? 0
        const continuationMerged = r.data?.continuationMerged ?? 0
        const duplicates = r.data?.duplicates ?? []
        setNotice(
          tr('page.grading.identify.done', { assigned, unresolved }) +
            (merged > 0 ? tr('page.grading.identify.mergedSuffix', { merged }) : '') +
            (continuationMerged > 0
              ? tr('page.grading.identify.continuationSuffix', { merged: continuationMerged })
              : '') +
            (duplicates.length > 0
              ? tr('page.grading.identify.duplicatesSuffix', { names: duplicates.join('、') })
              : ''),
        )
        await refresh()
        return true
      } catch (err) {
        setErrorMsg(errText(err))
        return false
      } finally {
        setBusy(false)
      }
    },
    [refresh, t],
  )

  const abortGrading = useCallback(
    async (taskId: string) => {
      try {
        const r = await getAPI().grading.abort(taskId)
        if (!r.success) setErrorMsg(r.error ?? t('page.grading.error.mutationFailed', '操作失败'))
        return r.success
      } catch (err) {
        setErrorMsg(errText(err))
        return false
      }
    },
    [t],
  )

  /** 保存教师复核(复核工作台) */
  const saveReview = useCallback(
    async (taskId: string, paperId: string, review: TeacherReview) => {
      setBusy(true)
      setErrorMsg(null)
      try {
        const r = await getAPI().grading.saveReview(taskId, paperId, review)
        if (!r.success) {
          setErrorMsg(r.error ?? t('page.grading.error.mutationFailed', '操作失败'))
          return false
        }
        setNotice(t('page.grading.review.saved', '复核已保存'))
        await refresh()
        return true
      } catch (err) {
        setErrorMsg(errText(err))
        return false
      } finally {
        setBusy(false)
      }
    },
    [refresh, t],
  )

  /** 发布批改成绩进学业管线 */
  const publish = useCallback(
    async (taskId: string) => {
      setBusy(true)
      setErrorMsg(null)
      try {
        const r = await getAPI().grading.publish(taskId)
        if (!r.success) {
          setErrorMsg(r.error ?? t('page.grading.error.mutationFailed', '操作失败'))
          return false
        }
        // 防呆: IPC 响应跨进程边界,类型不保证运行时形状;skipped 缺失时
        // ?.length 链不得抛 TypeError(对照本文件 identifyPapers 的安全写法)
        const skipped = r.data?.skipped?.length ?? 0
        setNotice(
          tr('page.grading.publishDone', { n: r.data?.published ?? 0 }) +
            (skipped > 0 ? tr('page.grading.publishSkipSuffix', { n: skipped }) : ''),
        )
        await refresh()
        return true
      } catch (err) {
        setErrorMsg(errText(err))
        return false
      } finally {
        setBusy(false)
      }
    },
    [refresh, t],
  )

  return {
    tasks,
    loading,
    listReady,
    detail,
    busy,
    errorMsg,
    notice,
    clearFeedback: () => {
      setErrorMsg(null)
      setNotice(null)
    },
    loadTasks,
    selectTask,
    autopilot,
    createTask,
    updateTask,
    replaceRubric,
    deleteTask,
    importPapers,
    assignPaper,
    removePaper,
    mergePapers,
    setStatus,
    refresh,
    runGrading,
    regradePapers,
    identifyPapers,
    abortGrading,
    saveReview,
    publish,
  }
}
