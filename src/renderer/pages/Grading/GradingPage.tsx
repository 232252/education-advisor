// =============================================================
// 批改作业页面 — 内置 AI 批改子系统入口(侧边栏一级页)
// 布局同 Classes: 左任务列表 + 右任务详情。
// 流程: 新建任务(量规) → 导入试卷并归组 → 标记就绪 →
//       (P3)AI 批改 → (P4)复核 → 发布进学业分析。
// 「完全交给 AI」把前三步交给一条编排(ADR 0021);批完的汇报卡在任务详情顶部。
// =============================================================

import { isHomeworkTask } from '@shared/grading-helpers'
import type { AcademicConfig, GradingTask } from '@shared/types'
import { ClipboardCheck } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { EmptyState } from '../../components/EmptyState'
import { PageHeader } from '../../components/PageHeader'
import { TableSkeleton } from '../../components/Skeleton'
import { SplitPane } from '../../components/SplitPane'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { useLocateTarget } from '../../hooks/useLocateTarget'
import { tr, useT } from '../../i18n'
import { getAPI } from '../../lib/ipc-client'
import { btnStyle, cn } from '../../lib/ui-utils'
import { useClassStore } from '../../stores/class/store'
import { useGradingCompletionStore } from '../../stores/gradingCompletionStore'
import { useStudentStore } from '../../stores/student/store'
import { AutopilotDialog } from './components/AutopilotDialog'
import { TaskCreateDialog } from './components/TaskCreateDialog'
import { TaskDetail } from './components/TaskDetail'
import { useGradingData } from './hooks/useGradingData'

/** 任务状态徽章文案键(与 TaskDetail 共用口径,显式枚举) */
const STATUS_KEYS = {
  draft: 'page.grading.status.draft',
  ready: 'page.grading.status.ready',
  grading: 'page.grading.status.grading',
  review: 'page.grading.status.review',
  published: 'page.grading.status.published',
} as const

const STATUS_CLS: Record<GradingTask['status'], string> = {
  draft: 'bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300',
  ready: 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300',
  grading: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300',
  review: 'bg-purple-50 text-purple-600 dark:bg-purple-500/15 dark:text-purple-300',
  published: 'bg-green-50 text-green-600 dark:bg-green-500/15 dark:text-green-300',
}

export function GradingPage() {
  const { t } = useT()
  const grading = useGradingData()
  const [createOpen, setCreateOpen] = useState(false)
  const [autopilotOpen, setAutopilotOpen] = useState(false)
  const [academicConfig, setAcademicConfig] = useState<AcademicConfig | null>(null)

  const rawStudents = useStudentStore((s) => s.items)
  const students = useMemo(() => rawStudents.filter((s) => s.status !== 'Deleted'), [rawStudents])
  const classList = useClassStore((s) => s.items)
  // 共享 store 惰性拉取(TTL 内不重复 spawn)
  useEffect(() => {
    void useStudentStore.getState().fetchItems()
    void useClassStore.getState().fetchItems()
  }, [])

  useEffect(() => {
    void (async () => {
      const r = await getAPI().academic.getConfig()
      if (r.success && r.data) setAcademicConfig(r.data)
    })()
  }, [])

  const subjectOptions = useMemo(
    () => (academicConfig?.subjects ?? []).map((s) => ({ id: s.id, name: s.name })),
    [academicConfig],
  )
  const subjectNameById = useMemo(
    () => new Map(subjectOptions.map((s) => [s.id, s.name])),
    [subjectOptions],
  )
  const classOptions = useMemo(
    () => classList.filter((c) => !c.archived).map((c) => ({ classId: c.class_id, name: c.name })),
    [classList],
  )

  const selectedId = grading.detail?.id ?? null
  // 选中任务的批完汇报(换页回来也还在: 全局的通知监听记的)
  const completion = useGradingCompletionStore((s) =>
    selectedId ? s.completions[selectedId] : undefined,
  )

  // 通知中心点开一条批完汇报直达那个任务(?task_id=): 等列表拿到之后再消费参数
  useLocateTarget<GradingTask>({
    param: 'task_id',
    loading: grading.loading,
    ready: grading.listReady,
    items: grading.tasks,
    match: (task, targetId) => task.id === targetId,
    onLocate: (task) => grading.selectTask(task.id),
  })
  // 紧凑布局: 一次只显示一栏 — 选了任务整屏看详情 (头部自带关闭键回列表)
  const compact = useCompactLayout()

  const taskDetail = grading.detail ? (
    <TaskDetail
      key={grading.detail.id}
      task={grading.detail}
      students={students}
      subjectNameById={subjectNameById}
      busy={grading.busy}
      onClose={() => grading.selectTask(null)}
      onUpdateTask={grading.updateTask}
      onDeleteTask={grading.deleteTask}
      onSetStatus={grading.setStatus}
      onImportPapers={grading.importPapers}
      onAssignPaper={grading.assignPaper}
      onRemovePaper={grading.removePaper}
      onMergePapers={grading.mergePapers}
      onRunGrading={grading.runGrading}
      onRegradePapers={grading.regradePapers}
      onIdentifyPapers={grading.identifyPapers}
      onAbortGrading={grading.abortGrading}
      onRefresh={grading.refresh}
      onPublish={grading.publish}
      onSaveReview={grading.saveReview}
      onReplaceRubric={grading.replaceRubric}
      completion={completion}
    />
  ) : null

  // 任务列表节点: 选中详情时作为 SplitPane 左栏,否则独占整行
  const taskList = (
    <>
      {grading.loading ? (
        <TableSkeleton rows={5} cols={3} />
      ) : grading.tasks.length === 0 ? (
        <EmptyState
          icon={<ClipboardCheck className="h-6 w-6" />}
          title={t('page.grading.empty')}
          description={t('page.grading.emptyDesc')}
        />
      ) : (
        <ul className="space-y-2">
          {grading.tasks.map((task) => (
            <li key={task.id}>
              <button
                type="button"
                onClick={() => grading.selectTask(task.id)}
                className={`w-full rounded-xl border p-3 text-left transition-colors ${
                  task.id === selectedId
                    ? 'border-blue-300 bg-blue-50/50 dark:border-blue-500/40 dark:bg-blue-500/10'
                    : 'border-gray-200 hover:bg-gray-50 dark:border-white/10 dark:hover:bg-white/[0.04]'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="flex-1 truncate text-sm font-medium">{task.name}</span>
                  {/* 日常作业: 发布成绩那一套对它不适用,列表里一眼认出来 */}
                  {isHomeworkTask(task) && (
                    <span className="shrink-0 rounded-full bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800 dark:bg-teal-500/15 dark:text-teal-200">
                      {t('page.grading.kind.homework', '日常作业')}
                    </span>
                  )}
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLS[task.status]}`}
                  >
                    {t(STATUS_KEYS[task.status])}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                  <span>{task.semester}</span>
                  {task.className && <span>· {task.className}</span>}
                  <span>
                    ·{' '}
                    {tr('page.grading.count.papers', {
                      n: task.papers.length,
                    })}
                  </span>
                  {task.rubric.length > 0 && (
                    <span>
                      ·{' '}
                      {tr('page.grading.count.questions', {
                        n: task.rubric.length,
                      })}
                    </span>
                  )}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 紧凑布局下选了任务就不出页头: 详情头部自带返回与标题, 页头叠在上面要占约 170 像素 (ADR 0024) */}
      {!(compact && grading.detail) && (
        <PageHeader
          title={t('page.grading.title')}
          subtitle={t('page.grading.subtitle')}
          actions={
            <>
              <button
                type="button"
                onClick={() => void grading.loadTasks()}
                aria-label={t('common.refresh')}
                className={btnStyle('ghost')}
              >
                {t('common.refresh')}
              </button>
              <button
                type="button"
                onClick={() => setAutopilotOpen(true)}
                title={t(
                  'page.grading.autopilot.actionTitle',
                  '选好作业交给 AI：建任务、认标准、认人、开批，批完通知你',
                )}
                className={btnStyle('secondary')}
                data-testid="grading-autopilot-open"
              >
                {t('page.grading.autopilot.title', '完全交给 AI')}
              </button>
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                aria-label={t('page.grading.add')}
                data-testid="grading-create-open"
                className={btnStyle('primary')}
              >
                + {t('page.grading.add')}
              </button>
            </>
          }
        />
      )}

      {/* 反馈条 */}
      {grading.errorMsg && (
        <div className="flex-shrink-0 flex items-center justify-between bg-red-50 px-6 py-1.5 text-xs text-red-600 dark:bg-red-900/20 dark:text-red-300">
          <span className="truncate">{grading.errorMsg}</span>
          <button
            type="button"
            onClick={grading.clearFeedback}
            className="ml-2 shrink-0 hover:underline"
          >
            {t('common.close')}
          </button>
        </div>
      )}
      {grading.notice && (
        <div className="flex-shrink-0 bg-green-50 px-6 py-1.5 text-xs text-green-600 dark:bg-green-900/20 dark:text-green-400">
          {grading.notice}
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
        {grading.detail ? (
          // 任务列表 | 详情 可拖动分栏(占比记忆,双击复位)。
          // 紧凑布局下选了任务就整屏看详情、不出列表 (ADR 0024): 做法是把分栏的左栏留空藏起来,
          // 而不是另铺一层 —— 两种布局下任务详情是同一个元素、在同一个位置上,
          // 平板转屏换外壳时它 (连同正在复核的那一份、没保存的改分) 不重挂载 (ADR 0025)
          <SplitPane
            storageKey="grading.pageSplit"
            defaultRatio={0.38}
            className="h-full w-full"
            hideLeft={compact}
          >
            {compact ? null : (
              <div className="h-full overflow-y-auto border-r border-gray-200 px-6 py-4 dark:border-white/[0.06]">
                {taskList}
              </div>
            )}
            <div
              className={cn('flex h-full flex-col overflow-hidden', compact && 'w-full min-w-0')}
              data-testid={compact ? 'grading-detail-pane' : undefined}
            >
              {taskDetail}
            </div>
          </SplitPane>
        ) : (
          <div
            className={
              compact ? 'w-full overflow-y-auto px-4 py-3' : 'w-full overflow-y-auto px-6 py-4'
            }
            data-testid={compact ? 'grading-task-list' : undefined}
          >
            {taskList}
          </div>
        )}
      </div>

      {/* 完全交给 AI: 选作业 → AI 建任务、认标准、认人、开批 */}
      {autopilotOpen && (
        <AutopilotDialog
          classOptions={classOptions}
          running={grading.busy}
          onClose={() => setAutopilotOpen(false)}
          onRun={grading.autopilot}
          onOpenTask={(taskId) => grading.selectTask(taskId)}
        />
      )}

      {/* 新建任务弹层 */}
      {createOpen && (
        <TaskCreateDialog
          subjectOptions={subjectOptions}
          classOptions={classOptions}
          saving={grading.busy}
          onClose={() => setCreateOpen(false)}
          onCreate={grading.createTask}
        />
      )}
    </div>
  )
}
