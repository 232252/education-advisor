// =============================================================
// 学生档案组件 — 多选项卡详细视图
// 选项卡: 概览 | 档案 | 事件 | 学业 | AI分析 | 家校沟通
// AI 运行逻辑提取至 hooks/useAgentAnalysis,
// 事件过滤提取至 lib/event-filters
// =============================================================

import type { EAAStudent } from '@shared/types'
import type { LucideIcon } from 'lucide-react'
import {
  BarChart3,
  BookOpen,
  Bot,
  ClipboardList,
  History,
  MessageCircleHeart,
  Printer,
} from 'lucide-react'
import { lazy, Suspense, useMemo, useState } from 'react'
import { Button } from '../../components/Button'
import { PageHeader } from '../../components/PageHeader'
import { PrintOverlay } from '../../components/print/PrintOverlay'
import { StudentReportDocument } from '../../components/print/StudentReportDocument'
import { useStudentPrintData } from '../../components/print/useStudentPrintData'
import { CardSkeleton } from '../../components/Skeleton'
import { Tabs } from '../../components/Tabs'
import { useAutoDismiss } from '../../hooks/useAutoDismiss'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { useTheme } from '../../hooks/useTheme'
import { useT } from '../../i18n'
import { cn, riskColor } from '../../lib/ui-utils'
import { AddEventInline } from './components'
import { useAgentAnalysis } from './hooks/useAgentAnalysis'
import { useStudentProfileData } from './hooks/useStudentProfileData'
import { type EventScoreFilter, type EventTimeRange, filterEvents } from './lib/event-filters'
import type { StudentProfileTabId } from './lib/profile-tabs'

// 6 个选项卡懒加载: 同一时刻仅渲染一个 tab,静态全量打包使 StudentsPage
// 成最大页面 chunk(103KB);lazy 后首开档案只载 overview,切 tab 毫秒级取chunk
const AcademicsTab = lazy(() =>
  import('./tabs/AcademicsTab').then((m) => ({ default: m.AcademicsTab })),
)
const AIAnalysisTab = lazy(() =>
  import('./tabs/AIAnalysisTab').then((m) => ({ default: m.AIAnalysisTab })),
)
const EventsTab = lazy(() => import('./tabs/EventsTab').then((m) => ({ default: m.EventsTab })))
const HomeSchoolTab = lazy(() =>
  import('./tabs/HomeSchoolTab').then((m) => ({ default: m.HomeSchoolTab })),
)
const OverviewTab = lazy(() =>
  import('./tabs/OverviewTab').then((m) => ({ default: m.OverviewTab })),
)
// batch253:档案选项卡经 ProfilePanel 进 —— 档案没加载成功时不渲染编辑表单
const ProfilePanel = lazy(() =>
  import('./tabs/ProfilePanel').then((m) => ({ default: m.ProfilePanel })),
)

interface StudentProfileProps {
  student: EAAStudent
  onClose: () => void
  onRefresh: () => void
  /** URL 定位时打开指定选项卡（如 tab=ai） */
  initialTab?: StudentProfileTabId
}

type TabId = StudentProfileTabId

export function StudentProfile({ student, onClose, onRefresh, initialTab }: StudentProfileProps) {
  const { t } = useT()
  // 模块级常量 — StudentProfile 的 tabs 固定不变
  const STUDENT_PROFILE_TABS: Array<{ key: TabId; label: string; icon: LucideIcon }> = [
    { key: 'overview', label: t('page.students.tab.overview', '概览'), icon: BarChart3 },
    { key: 'profile', label: t('page.students.tab.profile', '档案'), icon: ClipboardList },
    { key: 'events', label: t('page.students.tab.events', '事件'), icon: History },
    { key: 'academics', label: t('page.students.tab.academics', '学业'), icon: BookOpen },
    { key: 'ai', label: t('page.students.tab.ai', 'AI分析'), icon: Bot },
    {
      key: 'home_school',
      label: t('page.students.tab.homeSchool', '家校沟通'),
      icon: MessageCircleHeart,
    },
  ]
  const [activeTab, setActiveTab] = useState<TabId>(initialTab ?? 'overview')
  // 数据加载接入 Phase 1 useMultiLoader（替代原 loadAllData + currentNameRef stale guard）
  const {
    score,
    history,
    reasonCodes,
    agents,
    profileData,
    profileState,
    errors: profileErrors,
    reload: reloadProfileData,
  } = useStudentProfileData(student.name)
  // AI 分析域（agent 选择/运行/保存,合并原 runSelectedAgents/runAllAgents 重复逻辑）
  const {
    aiRunning,
    aiOutput,
    aiMessage,
    aiSaved,
    toggleAgent,
    selectedAgents,
    runSelected,
    runAll,
    saveAiResult,
  } = useAgentAnalysis(student, agents, profileData)
  const [eventFilter, setEventFilter] = useState<EventScoreFilter>('all')
  const [eventTimeRange, setEventTimeRange] = useState<EventTimeRange>('all')
  const [showAddEvent, setShowAddEvent] = useState(false)
  const [actionMsg, setActionMsg] = useState('')
  const setActionMsgAuto = useAutoDismiss<string>(setActionMsg, '')
  // 打印/PDF 报告(按需加载成绩/考试/科目数据)
  const printReport = useStudentPrintData(student)
  // 事件搜索/日期范围状态
  const [searchQuery, setSearchQuery] = useState('')
  const [dateStart, setDateStart] = useState('')
  const [dateEnd, setDateEnd] = useState('')
  const theme = useTheme()
  const isDark = theme === 'dark'
  // 紧凑布局: 档案整屏显示, 右上的关闭按钮换成标题左侧的返回
  const compact = useCompactLayout()

  // 过滤: 分数方向 + 时间范围（纯函数提取至 lib/event-filters）
  const filteredEvents = useMemo(
    () => filterEvents(history?.events ?? [], eventFilter, eventTimeRange),
    [history, eventFilter, eventTimeRange],
  )

  // tabs 已提升为模块级常量 STUDENT_PROFILE_TABS

  return (
    <div className="h-full flex flex-col bg-white dark:bg-surface-primary">
      {/* 头部 */}
      <PageHeader
        size="sm"
        title={student.name}
        onBack={compact ? onClose : undefined}
        actions={
          <>
            <Button
              onClick={() => setShowAddEvent(!showAddEvent)}
              aria-label={
                showAddEvent
                  ? t('page.students.addEvent.ariaCancel', '取消添加事件')
                  : t('page.students.addEvent.aria', '添加事件')
              }
            >
              {showAddEvent
                ? t('page.students.addEvent.cancel', '取消添加')
                : t('page.students.addEvent', '+ 添加事件')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                reloadProfileData()
                onRefresh()
              }}
              aria-label={t('common.refresh', '刷新')}
            >
              {t('page.students.refresh', '🔄 刷新')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => setActiveTab('ai')}
              aria-label={t('page.students.aiAnalysis', 'AI 分析')}
            >
              {t('page.students.aiAnalysisBtn', '🤖 AI 分析')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => void printReport.openPrint()}
              disabled={printReport.loading}
              aria-label={t('page.students.printReport', '打印报告')}
              title={t('print.action', '打印 / 导出 PDF')}
            >
              <Printer className="mr-1 inline-block h-3.5 w-3.5 align-[-2px]" aria-hidden />
              {printReport.loading
                ? t('page.students.printLoading', '加载中…')
                : t('page.students.printReport', '打印报告')}
            </Button>
            {!compact && (
              <Button
                variant="ghost"
                onClick={onClose}
                className="text-2xl"
                aria-label={t('common.close', '关闭')}
              >
                &times;
              </Button>
            )}
          </>
        }
      />
      {/* 学生概要信息条 */}
      <div
        className={cn(
          'flex items-center gap-2 py-2 text-xs text-gray-500 dark:text-gray-400 bg-gray-50/50 dark:bg-surface-tertiary/50',
          compact ? 'px-4' : 'px-6',
        )}
      >
        <span className={riskColor(student.risk)}>
          {t('page.students.riskLabel', '风险')}: {student.risk}
        </span>
        <span className="text-gray-300 dark:text-gray-600">|</span>
        <span>
          {t('page.students.scoreLabel', '分数')}:{' '}
          <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
            {student.score.toFixed(1)}
          </span>
        </span>
        <span className="text-gray-300 dark:text-gray-600">|</span>
        <span>
          {student.events_count} {t('page.students.eventsUnit', '事件')}
        </span>
      </div>

      {actionMsg && (
        <div className="px-4 py-2 bg-blue-500/20 text-blue-600 dark:text-blue-300 text-xs">
          {actionMsg}
        </div>
      )}

      {showAddEvent && (
        <AddEventInline
          studentName={student.name}
          reasonCodes={reasonCodes}
          onDone={() => {
            setShowAddEvent(false)
            reloadProfileData()
            onRefresh()
            setActionMsgAuto(t('toast.students.eventAdded', '事件已添加'))
          }}
        />
      )}

      {/* 选项卡导航 */}
      <Tabs
        tabs={STUDENT_PROFILE_TABS}
        active={activeTab}
        onChange={setActiveTab}
        label={t('page.students.profile.title', '学生档案')}
        idPrefix="student-profile"
        className="px-4 bg-gray-50/50 dark:bg-surface-tertiary/50"
      />

      {/* 选项卡内容(tab chunk 加载窗口显示卡片骨架) */}
      <div className="flex-1 overflow-y-auto p-4">
        <Suspense
          fallback={
            <div className="space-y-4">
              <CardSkeleton />
              <CardSkeleton />
            </div>
          }
        >
          {activeTab === 'overview' && (
            <OverviewTab student={student} score={score} history={history} isDark={isDark} />
          )}
          {activeTab === 'profile' && (
            <ProfilePanel
              key={student.name}
              student={student}
              profileData={profileData}
              state={profileState}
              error={profileErrors.profileData}
              onRetry={() => reloadProfileData()}
              onUpdate={() => reloadProfileData()}
            />
          )}
          {activeTab === 'events' && (
            <EventsTab
              events={filteredEvents}
              eventFilter={eventFilter}
              onFilterChange={setEventFilter}
              timeRange={eventTimeRange}
              onTimeRangeChange={setEventTimeRange}
              reasonCodes={reasonCodes}
              studentName={student.name}
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              dateStart={dateStart}
              onDateStartChange={setDateStart}
              dateEnd={dateEnd}
              onDateEndChange={setDateEnd}
              onRefresh={() => {
                reloadProfileData()
                onRefresh()
              }}
            />
          )}
          {activeTab === 'academics' && (
            <AcademicsTab
              studentName={student.name}
              entityId={student.entity_id}
              studentClassId={student.class_id}
              isDark={isDark}
            />
          )}
          {activeTab === 'ai' && (
            <AIAnalysisTab
              agents={agents}
              selectedAgents={selectedAgents}
              onToggleAgent={toggleAgent}
              onRunSelected={runSelected}
              onRunAll={runAll}
              running={aiRunning}
              output={aiOutput}
              message={aiMessage}
              aiSaved={aiSaved}
              onSaveResult={saveAiResult}
              entityId={student.entity_id}
            />
          )}
          {activeTab === 'home_school' && (
            <HomeSchoolTab
              student={student}
              score={score}
              history={history}
              profileData={profileData}
              agents={agents}
            />
          )}
        </Suspense>
      </div>

      {/* 打印/PDF 报告预览 */}
      {printReport.open && printReport.data && (
        <PrintOverlay
          title={`${t('print.studentReport.title', '学生综合报告')} — ${student.name}`}
          onClose={printReport.closePrint}
        >
          <StudentReportDocument
            studentName={student.name}
            classId={student.class_id}
            score={score}
            profileData={profileData}
            events={history?.events ?? []}
            grades={printReport.data.grades}
            exams={printReport.data.exams}
            subjects={printReport.data.subjects}
          />
        </PrintOverlay>
      )}
    </div>
  )
}
