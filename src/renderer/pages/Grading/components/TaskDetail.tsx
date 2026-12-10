// =============================================================
// TaskDetail — 批改任务详情(右侧面板)
// 元信息 + 状态操作 + 量规编辑(draft/ready 可编辑,之后只读) + 试卷表
// + AI 批改启动/中止/重试失败 与实时进度(订阅 grading:progress)。
// P4 接「复核/发布」入口。
// =============================================================

import type { GradingRosterEntry, ImportPaperBatch } from '@shared/api/grading'
import {
  cleanPresetMarks,
  normalizeGradingKind,
  normalizeGradingStrategy,
  reviewPriority,
} from '@shared/grading-helpers'
import { buildHomeworkStats } from '@shared/homework-summary'
import type {
  EAAStudent,
  GradingCompletedEvent,
  GradingProgressEvent,
  GradingTask,
  PrintOrder,
  RubricQuestion,
  TeacherReview,
} from '@shared/types'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  GradingMarksDocument,
  type GradingMarksMode,
} from '../../../components/print/GradingMarksDocument'
import { OverlayPrintDocument } from '../../../components/print/OverlayPrintDocument'
import { PrintOverlay } from '../../../components/print/PrintOverlay'
import { useCompactLayout } from '../../../hooks/useCompactLayout'
import { useIpcSubscription } from '../../../hooks/useIpcSubscription'
import { tr, useT } from '../../../i18n'
import { getAPI } from '../../../lib/ipc-client'
import { btnStyle, cn } from '../../../lib/ui-utils'
import { useClassStore } from '../../../stores/class/store'
import { useGradingMarksPrint } from '../hooks/useGradingMarksPrint'
import { progressPercent } from '../lib/progress'
import { CompletionCard } from './CompletionCard'
import { ExtremeAiConfirmDialog, useExtremeStrategyGate } from './ExtremeAiConfirm'
import { HomeworkBriefField } from './HomeworkBriefField'
import { HomeworkSummaryCard } from './HomeworkSummaryCard'
import { PapersTable } from './PapersTable'
import { ReviewWorkbench } from './ReviewWorkbench'
import { RubricEditor } from './RubricEditor'

/** 任务状态 → 徽章 i18n 键(显式枚举,不用模板动态键) */
const TASK_STATUS_KEYS = {
  draft: 'page.grading.status.draft',
  ready: 'page.grading.status.ready',
  grading: 'page.grading.status.grading',
  review: 'page.grading.status.review',
  published: 'page.grading.status.published',
} as const

/** 批改口径 → i18n 键(显式枚举,不用模板动态键) */
const TASK_MODE_KEYS = {
  strict: 'page.grading.mode.strict',
  normal: 'page.grading.mode.normal',
  lenient: 'page.grading.mode.lenient',
} as const

/** 批改模式 → i18n 键(显式枚举,不用模板动态键) */
const TASK_STRATEGY_KEYS = {
  fast: 'page.grading.strategy.fast',
  standard: 'page.grading.strategy.standard',
  dual: 'page.grading.strategy.dual',
  extreme: 'page.grading.strategy.extreme',
} as const

const STATUS_BADGE_CLS: Record<GradingTask['status'], string> = {
  draft: 'bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300',
  ready: 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300',
  grading: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300',
  review: 'bg-purple-50 text-purple-600 dark:bg-purple-500/15 dark:text-purple-300',
  published: 'bg-green-50 text-green-600 dark:bg-green-500/15 dark:text-green-300',
}

interface TaskDetailProps {
  task: GradingTask
  students: EAAStudent[]
  subjectNameById: Map<string, string>
  busy: boolean
  onClose: () => void
  onUpdateTask: (taskId: string, patch: Record<string, unknown>) => Promise<boolean>
  onDeleteTask: (taskId: string) => Promise<boolean>
  onSetStatus: (taskId: string, status: GradingTask['status']) => Promise<boolean>
  onImportPapers: (taskId: string, batches: ImportPaperBatch[]) => Promise<boolean>
  onAssignPaper: (taskId: string, paperId: string, studentName: string | null) => Promise<boolean>
  onRemovePaper: (taskId: string, paperId: string) => Promise<boolean>
  /** 多页归组人工合并(把 source 卷页面并入 anchor 卷) */
  onMergePapers: (taskId: string, anchorId: string, sourceId: string) => Promise<boolean>
  onRunGrading: (taskId: string, roster?: GradingRosterEntry[]) => Promise<boolean>
  onRegradePapers: (taskId: string, paperIds: string[]) => Promise<boolean>
  onIdentifyPapers: (taskId: string, roster: GradingRosterEntry[]) => Promise<boolean>
  onAbortGrading: (taskId: string) => Promise<boolean>
  onRefresh: () => Promise<void>
  onPublish: (taskId: string) => Promise<boolean>
  onSaveReview: (taskId: string, paperId: string, review: TeacherReview) => Promise<boolean>
  /** 日常作业换标准重批: 清掉已有批改结果与复核,任务回到就绪 */
  onReplaceRubric: (taskId: string, rubric: RubricQuestion[]) => Promise<boolean>
  /** 这一次的批完汇报(批完汇报卡据此说「先不发布」);换页回来可能没有 */
  completion?: GradingCompletedEvent
}

export function TaskDetail({
  task,
  students,
  subjectNameById,
  busy,
  onClose,
  onUpdateTask,
  onDeleteTask,
  onSetStatus,
  onImportPapers,
  onAssignPaper,
  onRemovePaper,
  onMergePapers,
  onRunGrading,
  onRegradePapers,
  onIdentifyPapers,
  onAbortGrading,
  onRefresh,
  onPublish,
  onSaveReview,
  onReplaceRubric,
  completion,
}: TaskDetailProps) {
  const { t } = useT()
  const [rubricDraft, setRubricDraft] = useState<RubricQuestion[]>(task.rubric)
  const [confirmDelete, setConfirmDelete] = useState(false)
  // 日常作业批完后改标准的两段式确认(清掉已有结果,必须让教师明确点一次)
  const [confirmReplace, setConfirmReplace] = useState(false)
  const [progress, setProgress] = useState<GradingProgressEvent | null>(null)
  const [reviewingPaperId, setReviewingPaperId] = useState<string | null>(null)
  // 紧凑布局: 头部操作分主次, 次操作点「更多操作」才展开 (ADR 0024)
  const compact = useCompactLayout()
  const [moreOpen, setMoreOpen] = useState(false)
  // 试卷那一节: 批完汇报卡的「去试卷表处理」滚到这里
  const papersRef = useRef<HTMLElement>(null)
  // 本班名单为空时教师显式选择「显示全校」;默认严格限定本班,不再静默回退全校
  const [showAllStudents, setShowAllStudents] = useState(false)
  const marksPrint = useGradingMarksPrint()
  // 打印版式: 痕迹卷(重印照片) / 批阅报告 / 套打原卷(红笔回写)
  const [marksMode, setMarksMode] = useState<GradingMarksMode>('paper')
  // 连打/导出排序(与 @shared sortPapersForPrint 同值域;name-asc 默认)
  const [printOrder, setPrintOrder] = useState<PrintOrder>('name-asc')
  const classList = useClassStore((s) => s.items)
  const classOptions = useMemo(() => classList.filter((c) => !c.archived), [classList])

  // 批改进度订阅: 只关心当前任务;done 后刷新任务列表与详情
  useIpcSubscription<GradingProgressEvent>(
    (cb) => getAPI().grading.onProgress(cb),
    (e) => {
      if (e.taskId !== task.id) return
      setProgress(e)
      if (e.phase === 'done') void onRefresh()
    },
  )

  // 保存量规后服务端返回新 rubric 时同步草稿;切任务由父组件 key 重挂载兜底
  useEffect(() => {
    setRubricDraft(task.rubric)
    setConfirmReplace(false)
  }, [task.rubric])

  // 任务类型归一: 旧任务没有 kind,一律按考试卷
  const homework = normalizeGradingKind(task.kind) === 'homework'
  // 日常作业的标准常由 AI 拟定,批完后教师才发现要改: 复核态仍可编辑(保存走「换标准重批」)
  const rubricReplaceable = homework && task.status === 'review'
  const rubricEditable = task.status === 'draft' || task.status === 'ready' || rubricReplaceable
  const rubricDirty = JSON.stringify(rubricDraft) !== JSON.stringify(task.rubric)

  const failedCount = task.papers.filter((p) => p.status === 'failed').length
  const pendingCount = task.papers.filter(
    (p) => p.studentName !== null && p.status === 'pending',
  ).length
  const unassignedCount = task.papers.filter((p) => p.studentName === null).length
  // 历史任务只存过班级名:按名称反查班级库兜底解析出 classId
  const resolvedClassId =
    task.classId ?? classOptions.find((c) => c.name === task.className)?.class_id ?? null
  const rosterStudents = useMemo<EAAStudent[]>(() => {
    const active = students.filter((s) => s.status === 'Active')
    const scoped = resolvedClassId ? active.filter((s) => s.class_id === resolvedClassId) : active
    // 本班在读名单为空时不再静默回退全校:留给教师显式决定(见 classRosterEmpty 警告条)
    if (scoped.length > 0) return scoped
    if (resolvedClassId) return showAllStudents ? active : []
    return active
  }, [students, resolvedClassId, showAllStudents])
  const classRosterEmpty = resolvedClassId !== null && rosterStudents.length === 0
  const roster = useMemo<GradingRosterEntry[]>(
    // 只送姓名:卷面上只会出现姓名/学号/考号,entity_id 等非数字别名
    // 对身份匹配没有意义,反而会把「考号 01」误配到 ent_xxx01(09-13 实测)。
    // 学号/考号别名由主进程 enrichRosterWithProfiles 从档案补齐。
    () => rosterStudents.map((s) => ({ name: s.name })),
    [rosterStudents],
  )
  // 日常作业的作业汇总: 已交/未交名单取自上面的本班名单(与导出同一份)
  const homeworkStats = useMemo(
    () =>
      buildHomeworkStats(
        task,
        roster.map((r) => r.name),
      ),
    [task, roster],
  )
  const canRun =
    (task.status === 'ready' || task.status === 'review') &&
    pendingCount + failedCount + unassignedCount > 0
  const running = task.status === 'grading'
  // 可复核 = 有 AI 结果的试卷(复核/已发布态);排序用 reviewPriority:
  // 双评分歧最优先,其次含待斟酌题(confidence=medium 或 low,四档都会产生),普通卷最后
  const reviewablePapers = task.papers
    .filter((p) => p.ai)
    .sort((a, b) => reviewPriority(a) - reviewPriority(b))
  const reviewable =
    (task.status === 'review' || task.status === 'published') && reviewablePapers.length > 0

  const saveRubric = async () => {
    // 复核态的保存是「换标准重批」(会清掉已有结果): 两段式确认,同删除的惯例
    if (rubricReplaceable && !confirmReplace) {
      setConfirmReplace(true)
      return
    }
    setConfirmReplace(false)
    const cleaned = rubricDraft
      .filter((q) => q.title.trim().length > 0 && q.fullMark > 0)
      .map((q, i) => {
        const marks = cleanPresetMarks(q.presetMarks)
        return { ...q, order: i + 1, presetMarks: marks }
      })
    // 普通改量规的入口在复核态会被服务层以「量规锁定」拒绝,所以这里走专门的通道
    if (rubricReplaceable) await onReplaceRubric(task.id, cleaned)
    else await onUpdateTask(task.id, { rubric: cleaned })
  }

  /** 导入成功后自动跑一轮卷面识别(读姓名/编号→留痕+唯一命中自动归组),教师只需纠正例外 */
  const handleImportPapers: TaskDetailProps['onImportPapers'] = async (taskId, batches) => {
    const ok = await onImportPapers(taskId, batches)
    if (
      ok &&
      roster.length > 0 &&
      (task.status === 'draft' || task.status === 'ready' || task.status === 'review')
    ) {
      await onIdentifyPapers(taskId, roster)
    }
    return ok
  }

  /** CSV 由 Host 生成一次性受控下载任务，不再弹主机保存框。任务与名单由这里传: 不依赖批阅痕迹预览有没有开过。 */
  const exportSummaryCsv = () =>
    marksPrint.exportSummaryCsv(
      task,
      roster.map((r) => r.name),
    )

  const metaChip = (label: string, value?: string) =>
    value ? (
      <span className="rounded-md bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-white/10 dark:text-gray-300">
        {label}: {value}
      </span>
    ) : null

  // 口径归一: 历史/手改任务 JSON 可能缺字段或带非法值,一律按正常展示
  const gradingMode =
    task.gradingMode === 'strict' || task.gradingMode === 'lenient' ? task.gradingMode : 'normal'
  // 模式归一: 缺省/非法回落 standard(含极致 AI;此前未知策略会被静默显示成标准)
  const gradingStrategy = normalizeGradingStrategy(task.gradingStrategy)
  const extremeGate = useExtremeStrategyGate(gradingStrategy, (next) => {
    void onUpdateTask(task.id, { gradingStrategy: next })
  })

  const marksOverlay =
    marksPrint.task && marksPrint.views ? (
      <PrintOverlay
        title={
          marksPrint.views.length === 1
            ? `${t('print.gradingMarks.title', '批阅痕迹')} — ${marksPrint.views[0]?.paper.studentName ?? t('print.gradingMarks.unassigned', '未归组')}`
            : `${t('print.gradingMarks.title', '批阅痕迹')} — ${marksPrint.task.name} (${tr('page.grading.count.papers', { n: marksPrint.views.length })})`
        }
        onClose={marksPrint.close}
        printLabel={
          marksMode === 'overlay' ? t('page.grading.overlay.printPreview', '打印预览') : undefined
        }
        toolbarHint={
          marksMode === 'overlay'
            ? t('page.grading.overlay.toolbarHint', '红笔套回原卷 · 不重印卷面')
            : undefined
        }
        onExportPdf={
          marksMode === 'overlay'
            ? undefined
            : () => marksPrint.exportPdf({ mode: marksMode, order: printOrder })
        }
        exportPdfLoading={marksPrint.exporting}
        toolbarExtra={
          <span className="flex items-center gap-1 rounded-md bg-white/10 p-0.5">
            {(
              [
                {
                  id: 'paper' as const,
                  hint: t('page.grading.printMode.paperHint', '重印批过的照片'),
                },
                {
                  id: 'report' as const,
                  hint: t('page.grading.printMode.reportHint', '得分表与评语'),
                },
                {
                  id: 'overlay' as const,
                  hint: t('page.grading.printMode.overlayHint', '红笔套回手里的原卷'),
                },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                title={m.hint}
                onClick={() => setMarksMode(m.id)}
                className={
                  marksMode === m.id
                    ? 'rounded bg-white px-2 py-0.5 text-xs font-medium text-gray-900'
                    : 'rounded px-2 py-0.5 text-xs text-gray-300 hover:text-white'
                }
              >
                {t(
                  m.id === 'paper'
                    ? 'page.grading.printMode.paper'
                    : m.id === 'report'
                      ? 'page.grading.printMode.report'
                      : 'page.grading.printMode.overlay',
                )}
              </button>
            ))}
          </span>
        }
        contentClassName={
          marksMode === 'paper'
            ? '!px-2 !py-2'
            : marksMode === 'overlay'
              ? '!w-auto !max-w-none !min-h-0 !px-0 !py-0 !my-0 !rounded-none !shadow-none !bg-[#e4dfd4]'
              : undefined
        }
      >
        {marksMode === 'overlay' ? (
          <OverlayPrintDocument
            task={marksPrint.task}
            views={marksPrint.views}
            onRefresh={onRefresh}
            printOrder={printOrder}
          />
        ) : (
          <GradingMarksDocument task={marksPrint.task} papers={marksPrint.views} mode={marksMode} />
        )}
      </PrintOverlay>
    ) : null

  // 复核模式: 双栏工作台替换详情主体
  if (reviewingPaperId) {
    const target = task.papers.find((p) => p.id === reviewingPaperId) ?? reviewablePapers[0] ?? null
    if (target) {
      return (
        <>
          <ReviewWorkbench
            task={task}
            paperId={target.id}
            reviewablePapers={reviewablePapers}
            onClose={() => setReviewingPaperId(null)}
            onNavigate={setReviewingPaperId}
            onSaveReview={onSaveReview}
            onPrintMarks={(paper) => void marksPrint.printPapers(task, [paper])}
            printLoading={marksPrint.loading}
          />
          {marksOverlay}
        </>
      )
    }
    setReviewingPaperId(null)
  }

  // 头部的操作各写一份, 两种布局共用: 桌面全排在头部 (顺序见 return 里);
  // 紧凑布局分主次 —— 主操作留在头部, 次操作与删除收进「更多操作」(ADR 0024)
  const markReadyButton = task.status === 'draft' && task.papers.length > 0 && (
    <button
      type="button"
      onClick={() => void onSetStatus(task.id, 'ready')}
      disabled={busy}
      className={btnStyle('primary')}
    >
      {t('page.grading.detail.markReady')}
    </button>
  )
  const backToDraftButton = task.status === 'ready' && (
    <button
      type="button"
      onClick={() => void onSetStatus(task.id, 'draft')}
      disabled={busy}
      className={btnStyle('secondary')}
    >
      {t('page.grading.detail.backToDraft')}
    </button>
  )
  const runButton = canRun && (
    <button
      type="button"
      onClick={() => void onRunGrading(task.id, roster)}
      disabled={busy}
      className={btnStyle('primary')}
    >
      {task.status === 'review' && failedCount > 0
        ? t('page.grading.run.retryFailed')
        : t('page.grading.run.start')}
    </button>
  )
  const abortButton = running && (
    <button
      type="button"
      onClick={() => void onAbortGrading(task.id)}
      disabled={busy}
      className={btnStyle('danger')}
    >
      {t('page.grading.run.abort')}
    </button>
  )
  const reviewButton = reviewable && (
    <button
      type="button"
      onClick={() => setReviewingPaperId(reviewablePapers[0]?.id ?? null)}
      data-testid="grading-review-open"
      className={btnStyle('primary')}
    >
      {t('page.grading.review.open')}
    </button>
  )
  const exportGroup = reviewablePapers.length > 0 && (
    <>
      <button
        type="button"
        onClick={() => void marksPrint.printPapers(task, reviewablePapers, printOrder)}
        disabled={busy || marksPrint.loading}
        className={btnStyle('secondary')}
        title={t('page.grading.exportMarksTitle', '把卷面批注与得分导出为可打印 PDF')}
      >
        {marksPrint.loading
          ? t('page.grading.exportMarksLoading', '正在准备打印…')
          : t('page.grading.exportMarks', '导出批阅痕迹')}
      </button>
      <label
        className="flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-md bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-white/10 dark:text-gray-300"
        title={t('page.grading.printOrder.title', '导出/连打时的试卷顺序(按姓名发卷或按上传顺序)')}
      >
        {t('page.grading.printOrder.label', '打印顺序')}
        <select
          value={printOrder}
          onChange={(e) => setPrintOrder(e.target.value as PrintOrder)}
          disabled={busy || marksPrint.loading}
          className="min-w-0 cursor-pointer bg-transparent font-medium outline-none"
        >
          <option value="name-asc">{t('page.grading.printOrder.nameAsc', '姓名升序')}</option>
          <option value="name-desc">{t('page.grading.printOrder.nameDesc', '姓名降序')}</option>
          <option value="upload-asc">{t('page.grading.printOrder.uploadAsc', '上传顺序')}</option>
        </select>
      </label>
      <button
        type="button"
        onClick={() => void exportSummaryCsv()}
        disabled={busy || marksPrint.exportingCsv}
        className={btnStyle('secondary')}
        title={
          homework
            ? t(
                'page.grading.exportCsv.homeworkTitle',
                '已交/未交、按题情况、订正清单与讲评建议导出为 CSV(Excel 直开)',
              )
            : t(
                'page.grading.exportCsv.title',
                '逐题得分/总分/批语与班级统计导出为 CSV(Excel 直开)',
              )
        }
      >
        {marksPrint.exportingCsv
          ? t('page.grading.exportCsv.doing', '导出中…')
          : homework
            ? t('page.grading.exportCsv.homeworkLabel', '导出作业汇总')
            : t('page.grading.exportCsv.label', '导出成绩汇总')}
      </button>
    </>
  )
  // 日常作业不发布成绩(只出作业汇总),所以没有发布按钮
  const publishButton = !homework &&
    (task.status === 'review' || task.status === 'published') &&
    reviewablePapers.length > 0 && (
      <button
        type="button"
        onClick={() => void onPublish(task.id)}
        disabled={busy}
        className={btnStyle('primary')}
      >
        {task.status === 'published' ? t('page.grading.republish') : t('page.grading.publish')}
      </button>
    )
  const unpublishButton = task.status === 'published' && (
    <button
      type="button"
      onClick={() => void onSetStatus(task.id, 'review')}
      disabled={busy}
      className={btnStyle('secondary')}
      title={t('page.grading.unpublishTitle')}
    >
      {t('page.grading.unpublish')}
    </button>
  )
  const deleteControl = confirmDelete ? (
    <span className="flex items-center gap-1">
      <button
        type="button"
        onClick={async () => {
          const ok = await onDeleteTask(task.id)
          if (ok) onClose()
        }}
        disabled={busy}
        className={btnStyle('danger')}
      >
        {t('common.confirm')}
      </button>
      <button type="button" onClick={() => setConfirmDelete(false)} className={btnStyle('ghost')}>
        {t('common.cancel')}
      </button>
    </span>
  ) : (
    <button
      type="button"
      onClick={() => setConfirmDelete(true)}
      className={cn(btnStyle('ghost'), 'text-red-500')}
    >
      {t('page.grading.detail.delete')}
    </button>
  )
  const headerTitle = (
    <>
      <button
        type="button"
        onClick={onClose}
        className={cn(btnStyle('ghost'), '!px-2', compact && 'min-w-10')}
        aria-label={t('page.grading.detail.back')}
      >
        ←
      </button>
      {/* 紧凑布局下标题按内容宽度占位: 放不下的是后面的徽标和按钮,它们换行,
            标题不被挤成一个字;超长标题留在返回键这一行里截断。
            桌面布局下标题至少占十个字宽: 操作按钮多(重试失败 / 复核 / 导出 / 发布…)时同样让按钮换行,
            1384 宽的窗口里它曾被挤成「1…」。
            跟着 useCompactLayout 走, 不借 Tailwind 的 md 断点 (平板竖屏是紧凑布局, 断点见 ADR 0025) */}
      <h2
        className={cn(
          'flex-1 truncate text-sm font-semibold',
          compact ? 'max-w-[calc(100%-3rem)] flex-auto' : 'min-w-[10rem]',
        )}
      >
        {task.name}
      </h2>
      {homework && (
        <span className="rounded-full bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800 dark:bg-teal-500/15 dark:text-teal-200">
          {t('page.grading.kind.homework', '日常作业')}
        </span>
      )}
      <span
        className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_CLS[task.status]}`}
      >
        {t(TASK_STATUS_KEYS[task.status])}
      </span>
    </>
  )
  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 头部: 名称 + 状态徽章 + 操作。紧凑布局下标题一行、主操作一行, 次操作点「更多操作」才展开 (ADR 0024) */}
      {compact ? (
        <div
          data-testid="grading-detail-header"
          className="space-y-2 border-b border-gray-200 px-4 py-3 dark:border-white/[0.06]"
        >
          <div className="flex items-center gap-2">{headerTitle}</div>
          <div className="flex flex-wrap items-center gap-2">
            {markReadyButton}
            {runButton}
            {abortButton}
            {reviewButton}
            {publishButton}
            <button
              type="button"
              onClick={() => {
                // 删除的两段式确认 (确认 / 取消) 就在下面那一块里: 确认框开着时收起它 = 作废这次确认。
                // 不收起的话这个按钮像失灵了; 收起了却留着开着的确认框, 下次一开就是「确认」。
                if (confirmDelete) setConfirmDelete(false)
                setMoreOpen((open) => !open)
              }}
              aria-expanded={moreOpen}
              aria-controls="grading-detail-more-actions"
              data-testid="grading-detail-more-toggle"
              className={btnStyle('secondary')}
            >
              {moreOpen
                ? t('page.grading.detail.lessActions', '收起操作')
                : t('page.grading.detail.moreActions', '更多操作')}
            </button>
          </div>
          {moreOpen && (
            <div
              id="grading-detail-more-actions"
              data-testid="grading-detail-more-actions"
              className="flex flex-wrap items-center gap-2 rounded-lg bg-gray-50 p-2 dark:bg-white/[0.04]"
            >
              {backToDraftButton}
              {exportGroup}
              {unpublishButton}
              {deleteControl}
            </div>
          )}
        </div>
      ) : (
        <div
          data-testid="grading-detail-header"
          className="flex flex-wrap items-center gap-2 border-b border-gray-200 px-4 py-3 dark:border-white/[0.06]"
        >
          {headerTitle}
          {markReadyButton}
          {backToDraftButton}
          {runButton}
          {abortButton}
          {reviewButton}
          {exportGroup}
          {publishButton}
          {unpublishButton}
          {deleteControl}
        </div>
      )}

      <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {/* 元信息 */}
        {/* 带下拉的几块 (班级 / 批改口径 / 批改模式) 要能收缩, 放不下时下拉换到标签下一行:
            下拉的宽度跟着最长那个选项走, 英文界面 375 宽时「Grading strategy」那一块宽 367 像素、右边超出面板;
            硬挤在一行里选中的文字会被裁。中文手机上与桌面都放得下, 不变。 */}
        <div className="flex flex-wrap items-center gap-1.5">
          {metaChip(t('page.grading.task.semester'), task.semester)}
          {metaChip(t('page.grading.task.date'), task.examDate)}
          {task.status === 'grading' ? (
            metaChip(t('page.grading.task.class'), task.className)
          ) : (
            <label
              className="flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-md bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-white/10 dark:text-gray-300"
              title={t(
                'page.grading.task.classScopeTitle',
                '试卷归属与姓名识别默认只用该班级在读学生；不选则用全校名单',
              )}
            >
              {t('page.grading.task.class')}
              <select
                value={resolvedClassId ?? ''}
                onChange={(e) => {
                  const cls = classOptions.find((c) => c.class_id === e.target.value)
                  void onUpdateTask(task.id, {
                    classId: cls?.class_id,
                    className: cls?.name,
                  })
                }}
                disabled={busy}
                className="min-w-0 cursor-pointer bg-transparent font-medium outline-none"
              >
                <option value="">{t('page.grading.task.classAll', '全校名单')}</option>
                {classOptions.map((c) => (
                  <option key={c.class_id} value={c.class_id}>
                    {c.name}
                  </option>
                ))}
              </select>
              {!resolvedClassId && task.className && (
                <span
                  className="text-amber-600 dark:text-amber-400"
                  title={t(
                    'page.grading.detail.classUnmatchedTitle',
                    '原班级名在班级库中不存在，请重新选择班级',
                  )}
                >
                  ({task.className})
                </span>
              )}
            </label>
          )}
          {metaChip(
            t('page.grading.task.subject'),
            task.subjectId ? subjectNameById.get(task.subjectId) : undefined,
          )}
          {task.status === 'grading' ? (
            metaChip(t('page.grading.mode.label'), t(TASK_MODE_KEYS[gradingMode]))
          ) : (
            <label
              className="flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-md bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-white/10 dark:text-gray-300"
              title={t(
                'page.grading.mode.title',
                '给分松紧口径，影响 AI 批改的扣分尺度；改动后对之后的批改/重改生效',
              )}
            >
              {t('page.grading.mode.label', '批改口径')}
              <select
                value={gradingMode}
                onChange={(e) => void onUpdateTask(task.id, { gradingMode: e.target.value })}
                disabled={busy}
                className="min-w-0 cursor-pointer bg-transparent font-medium outline-none"
              >
                <option value="normal">{t('page.grading.mode.normal', '正常')}</option>
                <option value="strict">{t('page.grading.mode.strict', '严格')}</option>
                <option value="lenient">{t('page.grading.mode.lenient', '宽松')}</option>
              </select>
            </label>
          )}
          {task.status === 'grading' ? (
            metaChip(t('page.grading.strategy.label'), t(TASK_STRATEGY_KEYS[gradingStrategy]))
          ) : (
            <label
              className="flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-md bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-white/10 dark:text-gray-300"
              title={t(
                'page.grading.strategy.title',
                '批改流程档位：调用次数与准确率的权衡；改动后对之后的批改/重改生效',
              )}
            >
              {t('page.grading.strategy.label', '批改模式')}
              <select
                value={gradingStrategy}
                onChange={(e) =>
                  extremeGate.requestChange(e.target.value as typeof gradingStrategy)
                }
                disabled={busy}
                className="min-w-0 cursor-pointer bg-transparent font-medium outline-none"
              >
                <option value="fast">{t('page.grading.strategy.fast', '快改 · 整卷一次')}</option>
                <option value="standard">
                  {t('page.grading.strategy.standard', '标准 · 分题细改+复验')}
                </option>
                <option value="dual">
                  {t('page.grading.strategy.dual', '双评 · 双AI独立批改')}
                </option>
                <option value="extreme">
                  {t('page.grading.strategy.extreme', '极致 AI 模式 · 纯视觉+双子核验')}
                </option>
              </select>
            </label>
          )}
          {/* 日常作业的作业要求: 详情页看得到自己写了什么, 也能直接改(ADR 0023) */}
          <HomeworkBriefField
            taskId={task.id}
            homework={homework}
            brief={task.homeworkBrief}
            grading={task.status === 'grading'}
            busy={busy}
            onUpdateTask={onUpdateTask}
          />
        </div>

        {/* 本班在读名单为空:显式警告,不再静默回退全校 */}
        {classRosterEmpty && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs text-amber-700 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300">
            <span className="flex-1">
              {tr('page.grading.detail.classRosterEmpty', {
                className: task.className ?? resolvedClassId ?? '',
              })}
            </span>
            <button
              type="button"
              onClick={() => setShowAllStudents(true)}
              disabled={busy}
              className="shrink-0 rounded border border-amber-300 px-2 py-0.5 hover:bg-amber-100 dark:border-amber-500/40 dark:hover:bg-amber-500/20"
            >
              {t('page.grading.detail.showAllStudents', '显示全校学生')}
            </button>
          </div>
        )}
        {resolvedClassId !== null && showAllStudents && (
          <div className="flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-gray-300">
            <span className="flex-1">{t('page.grading.detail.showingAllStudents')}</span>
            <button
              type="button"
              onClick={() => setShowAllStudents(false)}
              disabled={busy}
              className="shrink-0 rounded border border-gray-300 px-2 py-0.5 hover:bg-gray-100 dark:border-white/20 dark:hover:bg-white/10"
            >
              {t('page.grading.detail.backToClassStudents', '恢复只看本班')}
            </button>
          </div>
        )}

        {/* 批完汇报: 批完之后才出现(有要处理的卷, 或考试卷带 AI 写的结果摘要) */}
        <CompletionCard
          task={task}
          completion={completion}
          onJumpToPapers={() =>
            // jsdom 没有 scrollIntoView; 页面的滚动容器是这一节的祖先
            papersRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
          }
        />

        {/* 批改进度(running 时实时;done 后保留汇总直到刷新) */}
        {progress && progress.taskId === task.id && (
          <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs dark:border-amber-500/20 dark:bg-amber-500/10">
            {progress.phase === 'done' || progress.prepare ? (
              <span className="text-amber-700 dark:text-amber-300">
                {progress.prepare
                  ? tr(
                      'page.grading.progress.prepareFailed',
                      { error: progress.error ?? '' },
                      '没能拟定作业标准：{error}（任务已回到「就绪」，可以再试，或自己录入标准）',
                    )
                  : tr('page.grading.progress.done', {
                      graded: progress.gradedCount ?? 0,
                      failed: progress.failedCount ?? 0,
                    })}
              </span>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-amber-700 dark:text-amber-300">
                  <span>
                    {progress.phase === 'failed'
                      ? tr('page.grading.progress.failedAt', {
                          student: progress.studentName ?? '',
                          index: progress.index ?? 0,
                          total: progress.total ?? 0,
                        })
                      : progress.phase === 'identify'
                        ? tr('page.grading.progress.identify', {
                            index: progress.index ?? 0,
                            total: progress.total ?? 0,
                          })
                        : tr('page.grading.progress.doing', {
                            student: progress.studentName ?? '',
                            index: progress.index ?? 0,
                            total: progress.total ?? 0,
                          })}
                  </span>
                  <span className="font-mono">
                    {progressPercent(progress.index ?? 0, progress.total ?? 0)}%
                  </span>
                </div>
                {progress.phase === 'stage' && (
                  <div className="text-[11px] text-amber-600/90 dark:text-amber-300/80">
                    {progress.stageTotal === 0
                      ? progress.stage
                      : tr('page.grading.progress.stage', {
                          stage: progress.stage ?? '',
                          index: progress.stageIndex ?? 0,
                          total: progress.stageTotal ?? 0,
                        })}
                  </div>
                )}
                <div className="h-1.5 overflow-hidden rounded-full bg-amber-100 dark:bg-amber-500/20">
                  <div
                    className="h-full rounded-full bg-amber-400 transition-all"
                    style={{
                      width: `${progressPercent(progress.index ?? 0, progress.total ?? 0)}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* 量规(日常作业叫评分标准,可由 AI 拟定) */}
        <section>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            {/* 「可不填」只对还没有标准的作业说; 有了标准(尤其已批完)再这么写会让人以为可以不管 */}
            <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400">
              {homework
                ? task.rubric.length === 0
                  ? t('page.grading.kind.rubricOptional', '评分标准（可不填）')
                  : t('page.grading.kind.rubricTitle', '评分标准')
                : t('page.grading.rubric.title')}
            </h3>
            {rubricEditable && rubricDirty && !confirmReplace && (
              <button
                type="button"
                onClick={() => void saveRubric()}
                disabled={busy}
                className={btnStyle('primary')}
              >
                {t('page.grading.rubric.save')}
              </button>
            )}
            {rubricEditable && rubricDirty && confirmReplace && (
              <span className="flex flex-wrap items-center gap-1 text-xs">
                <span className="text-amber-700 dark:text-amber-300">
                  {t(
                    'page.grading.rubric.replaceConfirm',
                    '改了标准要按新标准全部重批，已有的批改结果和复核会清掉',
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => void saveRubric()}
                  disabled={busy}
                  className={btnStyle('danger')}
                >
                  {t('page.grading.rubric.replaceGo', '保存，之后重新批改')}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReplace(false)}
                  className={btnStyle('ghost')}
                >
                  {t('common.cancel')}
                </button>
              </span>
            )}
          </div>
          {homework && task.rubricDraftedByAi && (
            <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-200">
              {t(
                'page.grading.rubric.aiDrafted',
                '这份标准是 AI 从学生作业拟定的，请核对题号与判定要点；有出入可以直接改',
              )}
            </p>
          )}
          {homework && task.rubric.length === 0 && rubricEditable && (
            <p className="mb-2 text-xs text-gray-600 dark:text-gray-300">
              {t(
                'page.grading.rubric.draftOnRunHint',
                '还没有评分标准：开始批改时 AI 会从学生作业拟定题目与判定要点',
              )}
            </p>
          )}
          {rubricEditable ? (
            <RubricEditor value={rubricDraft} onChange={setRubricDraft} />
          ) : (
            <ul className="space-y-1">
              {task.rubric.length === 0 && (
                <li className="text-xs text-gray-400">{t('page.grading.rubric.empty')}</li>
              )}
              {task.rubric.map((q, i) => (
                <li
                  key={q.id}
                  className="rounded-lg border border-gray-200 px-3 py-2 text-sm dark:border-white/10"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium">
                      {i + 1}. {q.title}
                    </span>
                    <span className="text-xs text-gray-500">
                      {q.fullMark} {t('page.grading.rubric.points')}
                    </span>
                  </div>
                  {q.referenceAnswer && (
                    <p className="mt-1 whitespace-pre-wrap text-xs text-gray-500 dark:text-gray-400">
                      {q.referenceAnswer}
                    </p>
                  )}
                  {(q.presetMarks?.length ?? 0) > 0 && (
                    <ul className="mt-1 flex flex-wrap gap-1">
                      {(q.presetMarks ?? []).map((m) => (
                        <li
                          key={`${q.id}-ro-${m.note}-${m.points}`}
                          className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600 dark:bg-white/10 dark:text-gray-300"
                        >
                          {m.points > 0 ? '+' : ''}
                          {m.points} {m.note}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* 日常作业: 作业汇总(已交/未交、按题情况、订正清单、讲评建议) */}
        {homework && <HomeworkSummaryCard stats={homeworkStats} notes={task.homeworkNotes} />}

        {/* 试卷 */}
        <section ref={papersRef}>
          <h3 className="mb-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
            {t('page.grading.papers.title')}
          </h3>
          <PapersTable
            task={task}
            students={rosterStudents}
            busy={busy}
            onImport={handleImportPapers}
            onAssign={onAssignPaper}
            onRemove={onRemovePaper}
            onMerge={onMergePapers}
            onReview={reviewable ? setReviewingPaperId : undefined}
            onExportMarks={
              reviewablePapers.length > 0
                ? (paperId) => {
                    const paper = task.papers.find((p) => p.id === paperId)
                    if (paper) void marksPrint.printPapers(task, [paper])
                  }
                : undefined
            }
            exportMarksLoading={marksPrint.loading}
            onRegrade={
              !running && task.status !== 'draft' && task.status !== 'ready'
                ? (paperId) => onRegradePapers(task.id, [paperId])
                : undefined
            }
            onIdentify={
              unassignedCount > 0 &&
              roster.length > 0 &&
              (task.status === 'draft' || task.status === 'ready' || task.status === 'review')
                ? () => void onIdentifyPapers(task.id, roster)
                : undefined
            }
          />
        </section>
      </div>
      {marksOverlay}
      <ExtremeAiConfirmDialog
        open={extremeGate.confirmOpen}
        onConfirm={extremeGate.onConfirm}
        onCancel={extremeGate.onCancel}
      />
    </div>
  )
}
