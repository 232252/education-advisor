// =============================================================
// useGradingMarksPrint — 批阅痕迹打印数据
// 加载扫描件 data URL;PrintOverlay 由调用方渲染(与成绩单 hook 同口径)。
// 排序用 @shared/grading-helpers 的 sortPapersForPrint(共享纯函数,
// 主进程 handler 校验同一值域)。
// =============================================================

import type { GradingDownloadTask, GradingPrintOptions } from '@shared/api/grading'
import { isHomeworkTask, sortPapersForPrint } from '@shared/grading-helpers'
import type { GradingPaper, GradingTask, PrintOrder } from '@shared/types'
import { useCallback, useRef, useState } from 'react'
import { tr, useT } from '../../../i18n'
import { getAPI } from '../../../lib/ipc-client'
import { toast } from '../../../stores/toastStore'
import { loadPaperImageUrls } from '../lib/paper-images'

export interface GradingMarksPrintView {
  paper: GradingPaper
  imageUrls: string[]
}

/** The URL is a same-origin, one-time gateway ticket; never a host file path. */
function downloadTask(task: GradingDownloadTask): void {
  const anchor = document.createElement('a')
  anchor.href = task.url
  anchor.download = task.fileName
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

export function useGradingMarksPrint() {
  const { t } = useT()
  const [task, setTask] = useState<GradingTask | null>(null)
  const [views, setViews] = useState<GradingMarksPrintView[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportingCsv, setExportingCsv] = useState(false)
  // 代际令牌: close/新导出递增,作废在途加载(同 useStudentPrintData 口径) —
  // 否则逐卷 await 期间关闭浮层,晚到的 setTask/setViews 把旧数据"复活"。
  const reqGenRef = useRef(0)

  const printPapers = useCallback(
    async (nextTask: GradingTask, papers: GradingPaper[], order: PrintOrder = 'name-asc') => {
      const graded = papers.filter((p) => p.ai)
      if (graded.length === 0) {
        toast.warning(t('page.grading.exportMarks.empty', '没有已批改的试卷可导出'))
        return
      }
      const gen = ++reqGenRef.current
      setLoading(true)
      try {
        const loaded: GradingMarksPrintView[] = []
        for (const paper of sortPapersForPrint(graded, order)) {
          const imageUrls = await loadPaperImageUrls(nextTask.id, paper)
          if (gen !== reqGenRef.current) return
          loaded.push({ paper, imageUrls })
        }
        if (gen !== reqGenRef.current) return
        setTask(nextTask)
        setViews(loaded)
      } catch (err) {
        if (gen !== reqGenRef.current) return
        console.error('[Print] load grading marks failed:', err)
        toast.error(t('print.loadFailed', '打印数据加载失败'))
      } finally {
        if (gen === reqGenRef.current) setLoading(false)
      }
    },
    [t],
  )

  /**
   * Host PDF task. The renderer sends task-scoped paper ids/options only; the
   * main process loads task files, prints in a hidden window and returns a
   * short-lived controlled download ticket.
   */
  const exportPdf = useCallback(
    async (options: GradingPrintOptions = {}) => {
      if (!task || !views) return
      setExporting(true)
      try {
        const r = await getAPI().grading.exportAnnotatedPdf(task.id, {
          ...options,
          paperIds: views.map((view) => view.paper.id),
          fileName:
            options.fileName ??
            tr('page.grading.exportPdf.defaultName', { name: task.name }, '{name}-批阅痕迹.pdf'),
          paperSpecId: options.paperSpecId ?? task.overlayPrint?.paperSpecId,
        })
        if (r.success && r.data) {
          downloadTask(r.data)
          toast.success(t('page.grading.exportPdf.done', 'PDF 已导出'))
        } else {
          toast.error(r.error ?? t('page.grading.exportPdf.fail', '导出失败'))
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      } finally {
        setExporting(false)
      }
    },
    [task, views, t],
  )

  /**
   * 导出成绩/作业汇总 CSV。
   * 任务由调用方传进来 —— 不读本钩子里的打印预览状态: 那份状态只有点过「导出批阅痕迹」
   * 才有值,以前因此「导出成绩汇总」在没开过预览时点了没反应(#69 把导出挪进本钩子时带进来的)。
   * rosterNames 是班级名单(日常作业的「未交」只能从名单算出来)。
   */
  const exportSummaryCsv = useCallback(
    async (task: GradingTask, rosterNames: string[] = []) => {
      setExportingCsv(true)
      try {
        const homework = isHomeworkTask(task)
        const r = await getAPI().grading.exportSummaryCsv(task.id, {
          fileName: homework
            ? tr(
                'page.grading.exportCsv.homeworkDefaultName',
                { name: task.name },
                '{name}-作业汇总.csv',
              )
            : tr('page.grading.exportCsv.defaultName', { name: task.name }, '{name}-成绩汇总.csv'),
          rosterNames,
        })
        if (r.success && r.data) {
          downloadTask(r.data)
          toast.success(
            homework
              ? t('page.grading.exportCsv.homeworkDone', '作业汇总已导出')
              : t('page.grading.exportCsv.done', 'CSV 已导出'),
          )
        } else {
          toast.error(r.error ?? t('page.grading.exportCsv.fail', '导出失败'))
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      } finally {
        setExportingCsv(false)
      }
    },
    [t],
  )

  const close = useCallback(() => {
    reqGenRef.current++
    setTask(null)
    setViews(null)
    setLoading(false)
  }, [])

  return {
    task,
    views,
    loading,
    exporting,
    exportingCsv,
    printPapers,
    exportPdf,
    exportSummaryCsv,
    close,
  }
}
