// =============================================================
// 学业管理页面 — 学生选择器 + 成绩总览 + 考试管理 + 成绩录入
// 独立页面, 非学生档案内的 Tab
//
// 4 个 Tab 组件在 ./tabs/ 目录:
//   - CompareTab / OverviewTab / ExamManagementTab / GradeEntryTab
// 本文件为编排层:
//   - 初始并行加载 ./hooks/useAcademicsData.ts (基于 useMultiLoader)
//   - 学生成绩按需加载 ./hooks/useStudentGrades.ts
//   - 左侧学生列表 UI 在 ./components/StudentSidebar.tsx
//   - 过滤/派生纯计算在 ./lib/academics-metrics.ts
//   - 默认科目/考试类型在 @shared/academic-defaults(与主进程共用单一来源)
//   - 多 Tab 共享的常量与纯函数位于 ./academics-shared.ts
// =============================================================

import { DEFAULT_EXAM_TYPES, DEFAULT_SUBJECTS } from '@shared/academic-defaults'
import type { SubjectDef } from '@shared/types'
import type { LucideIcon } from 'lucide-react'
import { ArrowLeft, BarChart3, ClipboardList, PencilLine, TrendingUp, Users } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Button } from '../../components/Button'
import { EmptyState } from '../../components/EmptyState'
import { LoadFailedBanner } from '../../components/LoadFailedBanner'
import { PageHeader } from '../../components/PageHeader'
import { Sheet } from '../../components/Sheet'
import { CardSkeleton, PageSkeleton } from '../../components/Skeleton'
import { Tabs } from '../../components/Tabs'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { useT } from '../../i18n'
import { extractSemesters, filterStudents } from '../../lib/academics'
import { CLASS_FILTER_ALL } from '../../lib/class-filter'
import { buildClassIdToNameMap } from '../../lib/class-utils'
import { getAPI } from '../../lib/ipc-client'
import { INPUT_BASE } from '../../lib/ui-utils'
import { toast } from '../../stores/toastStore'
import { type AcademicsTab, parseAcademicsTab } from './academics-tabs'
import { StudentSidebar } from './components/StudentSidebar'
import { useAcademicsData } from './hooks/useAcademicsData'
import { useStudentGrades } from './hooks/useStudentGrades'

// 4 个选项卡懒加载: 同一时刻仅渲染一个 tab,静态全量使 AcademicsPage
// 成第二大页面 chunk(63.5KB);lazy 后首开只载当前 tab,切换毫秒级取chunk
const CompareTab = lazy(() => import('./tabs/CompareTab').then((m) => ({ default: m.CompareTab })))
const ExamManagementTab = lazy(() =>
  import('./tabs/ExamManagementTab').then((m) => ({ default: m.ExamManagementTab })),
)
const GradeEntryTab = lazy(() =>
  import('./tabs/GradeEntryTab').then((m) => ({ default: m.GradeEntryTab })),
)
const OverviewTab = lazy(() =>
  import('./tabs/OverviewTab').then((m) => ({ default: m.OverviewTab })),
)

// =============================================================
// 主组件
// =============================================================

export function AcademicsPage() {
  const { t } = useT()
  // 紧凑布局: 左侧学生列表收进「选学生」抽屉, 内容区占满整宽
  const compact = useCompactLayout()
  const [pickerOpen, setPickerOpen] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()

  const TAB_LIST: Array<{ key: AcademicsTab; label: string; icon: LucideIcon }> = [
    { key: 'overview', label: t('page.academics.tab.overview', '成绩总览'), icon: BarChart3 },
    { key: 'exams', label: t('page.academics.tab.exams', '考试管理'), icon: ClipboardList },
    { key: 'entry', label: t('page.academics.tab.entry', '成绩录入'), icon: PencilLine },
    { key: 'compare', label: t('page.academics.tab.compare', '成绩对比'), icon: TrendingUp },
  ]

  // ===== 初始并行加载 (students / classList / config / exams) =====
  // batch255:errors 交回页面 —— 考试列表 / 配置拉不下来时要看得见,以前显示成「没有考试」
  const { data: initialData, loading, reload, errors: initialErrors } = useAcademicsData()
  const { students, classList, config, exams } = initialData

  // ===== 本地状态 =====
  const [selectedStudent, setSelectedStudent] = useState<string | null>(null)
  // 原页面不持久化 activeTab (无 localStorage)，因此不传 storageKey
  const [activeTab, setActiveTab] = useState<AcademicsTab>('overview')
  const [searchQuery, setSearchQuery] = useState('')
  // 流畅度(2026-09-02): 搜索防抖 — 与 Students 页一致,此前每击键全量过滤+整页重渲
  const [debouncedSearch, setDebouncedSearch] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 250)
    return () => clearTimeout(timer)
  }, [searchQuery])
  const [classFilter, setClassFilter] = useState<string>(CLASS_FILTER_ALL)
  const [semesterFilter, setSemesterFilter] = useState<string>('__ALL__')

  // ===== 学生成绩 (依赖 selectedStudent, 按需加载) =====
  const { grades, gradesLoading, gradesError, reloadGrades } = useStudentGrades(selectedStudent)

  /** 删除该生某场考试的全部成绩记录(清幽灵成绩;确认由 GradeTableCard 两段式完成) */
  const handleRemoveExamGrades = useCallback(
    async (examId: string) => {
      if (!selectedStudent) return false
      const r = await getAPI().academic.removeGrades(selectedStudent, examId)
      if (!r.success) {
        toast.error(r.error ?? t('page.academics.overview.removeExamFailed', '删除失败'))
        return false
      }
      toast.success(t('page.academics.overview.removeExamDone', '已删除该场考试的成绩记录'))
      await reloadGrades()
      return true
    },
    [selectedStudent, reloadGrades, t],
  )

  // ===== 派生数据 =====

  /** 当前使用的科目列表 (config 优先, 否则用默认) */
  const subjects = useMemo<SubjectDef[]>(
    () => (config?.subjects?.length ? config.subjects : DEFAULT_SUBJECTS),
    [config],
  )

  /** 当前使用的考试类型列表 */
  const examTypes = useMemo(
    () => (config?.defaultExamTypes?.length ? config.defaultExamTypes : DEFAULT_EXAM_TYPES),
    [config],
  )

  /** 科目 ID → SubjectDef 映射 */
  const subjectMap = useMemo(() => {
    const m: Record<string, SubjectDef> = {}
    for (const s of subjects) m[s.id] = s
    return m
  }, [subjects])

  /** 过滤后的学生列表 (按班级 + 搜索词,防抖 250ms) */
  const filteredStudents = useMemo(
    () => filterStudents(students, classFilter, debouncedSearch),
    [students, debouncedSearch, classFilter],
  )

  /** 班级 ID → 班级名称 */
  const classIdToName = useMemo(() => buildClassIdToNameMap(classList), [classList])

  /** 活跃班级列表 (未存档) */
  const activeClassList = useMemo(() => classList.filter((c) => !c.archived), [classList])

  /** 学期列表 (从 exams 中提取去重) */
  const semesterList = useMemo(() => extractSemesters(exams), [exams])

  /** 按学期过滤后的考试列表 */
  const filteredExams = useMemo(() => {
    if (semesterFilter === '__ALL__') return exams
    return exams.filter((e) => e.semester === semesterFilter)
  }, [exams, semesterFilter])

  /** 当前选中学生对象 */
  const selectedStudentObj = useMemo(
    () => students.find((s) => s.name === selectedStudent) ?? null,
    [students, selectedStudent],
  )

  // 默认选中第一个学生；URL entity_id 优先。不清空已选中的学生（避免 reload 闪回第一名）。
  useEffect(() => {
    if (students.length === 0) {
      setSelectedStudent(null)
      return
    }
    const entityId = searchParams.get('entity_id')
    const tab = parseAcademicsTab(searchParams.get('tab'))
    if (entityId) {
      const match = students.find((s) => s.entity_id === entityId)
      if (match) setSelectedStudent(match.name)
      else {
        setSelectedStudent((prev) =>
          prev && students.some((s) => s.name === prev) ? prev : students[0].name,
        )
      }
    } else {
      setSelectedStudent((prev) =>
        prev && students.some((s) => s.name === prev) ? prev : students[0].name,
      )
    }
    if (tab) setActiveTab(tab)
    if (entityId || searchParams.get('tab')) {
      setSearchParams({}, { replace: true })
    }
  }, [students, searchParams, setSearchParams])

  // ===== 事件处理 =====

  const handleSelectStudent = useCallback(
    (name: string) => {
      setSelectedStudent(name)
      setActiveTab('overview')
    },
    // setActiveTab 是 useState setter(静态引用),无需入 deps
    [],
  )

  const handleRefreshExams = useCallback(async () => {
    // 局部刷新 exams：用于"考试管理/成绩录入"中创建考试后的回调。
    // exams 来自 useAcademicsData 的派生数据（不可直接 setState），
    // 触发整体 reload 由 useMultiLoader 重新拉取并刷新派生数据；
    // unwrapExams 内部已调用 listExams，无需重复请求。
    try {
      reload()
    } catch (err) {
      console.warn('[Academics] Refresh exams failed:', err)
    }
  }, [reload])

  if (loading) {
    return <PageSkeleton />
  }

  return (
    <div className="flex h-full bg-canvas">
      {/* ===== 左侧: 学生列表 ===== */}
      {!compact && (
        <StudentSidebar
          students={filteredStudents}
          classFilter={classFilter}
          onClassFilterChange={setClassFilter}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          activeClassList={activeClassList}
          classIdToName={classIdToName}
          selectedStudent={selectedStudent}
          onSelectStudent={handleSelectStudent}
        />
      )}

      {/* ===== 右侧: 学业详情 ===== */}
      <main className="min-w-0 flex-1 overflow-y-auto">
        {/* 头部 */}
        <PageHeader
          title={t('page.academics.title', '学业管理')}
          subtitle={
            compact
              ? undefined
              : selectedStudentObj
                ? `${t('page.academics.currentStudent', '当前学生: ')}${selectedStudentObj.name}`
                : t('page.academics.selectStudentHint', '请从左侧选择学生')
          }
          size="md"
          sticky
          actions={
            <>
              {compact && (
                <Button
                  onClick={() => setPickerOpen(true)}
                  icon={<Users size={14} />}
                  data-testid="academics-pick-student"
                  aria-label={t('page.academics.pickStudent', '选择学生')}
                  className="max-w-full"
                >
                  <span className="truncate">
                    {selectedStudentObj?.name ?? t('page.academics.pickStudent', '选择学生')}
                  </span>
                </Button>
              )}
              {/* 学期筛选 */}
              <select
                value={semesterFilter}
                onChange={(e) => setSemesterFilter(e.target.value)}
                className={INPUT_BASE}
                title={t('page.academics.filterBySemester', '按学期筛选考试')}
                aria-label={t('page.academics.filterBySemester', '按学期筛选考试')}
              >
                <option value="__ALL__">{t('page.academics.allSemesters', '全部学期')}</option>
                {semesterList.map((sem) => (
                  <option key={sem} value={sem}>
                    {sem}
                  </option>
                ))}
              </select>
              <Button
                variant="secondary"
                onClick={reload}
                aria-label={t('page.academics.refreshExamList', '刷新考试列表')}
              >
                🔄 {t('common.refresh', '刷新')}
              </Button>
            </>
          }
        />

        {/* Tab 导航 */}
        <Tabs
          tabs={TAB_LIST}
          active={activeTab}
          onChange={setActiveTab}
          label={t('page.academics.title', '学业管理')}
          idPrefix="academics"
          className={compact ? 'gap-1 px-4 py-2' : 'gap-1 px-6 py-2'}
        />

        {/* Tab 内容(tab chunk 加载窗口显示卡片骨架) */}
        <div className={compact ? 'p-4' : 'p-6'}>
          <LoadFailedBanner errors={initialErrors} onRetry={reload} />
          <Suspense
            fallback={
              <div className="space-y-4">
                <CardSkeleton />
                <CardSkeleton />
              </div>
            }
          >
            {/* compare tab 是全班对比功能,不依赖 selectedStudent;exams tab 也独立 */}
            {!selectedStudent && activeTab !== 'exams' && activeTab !== 'compare' ? (
              <EmptyState
                icon={<ArrowLeft size={28} />}
                title={t('page.academics.toast.selectStudent', '请先选择学生')}
                description={
                  compact
                    ? undefined
                    : t(
                        'page.academics.selectStudentFirstDesc',
                        '从左侧学生列表中选择一个学生以查看学业详情',
                      )
                }
                action={
                  compact ? (
                    <Button
                      onClick={() => setPickerOpen(true)}
                      data-testid="academics-pick-student-empty"
                    >
                      {t('page.academics.pickStudent', '选择学生')}
                    </Button>
                  ) : undefined
                }
              />
            ) : activeTab === 'overview' ? (
              <OverviewTab
                studentName={selectedStudent ?? ''}
                studentClassId={selectedStudentObj?.class_id ?? null}
                entityId={selectedStudentObj?.entity_id}
                subjects={subjects}
                exams={filteredExams}
                grades={grades}
                gradesLoading={gradesLoading}
                gradesError={gradesError}
                onRetry={reloadGrades}
                onRemoveExamGrades={handleRemoveExamGrades}
              />
            ) : activeTab === 'exams' ? (
              <ExamManagementTab
                subjects={subjects}
                examTypes={examTypes}
                exams={exams}
                onRefresh={handleRefreshExams}
                students={students}
                classIdToName={classIdToName}
              />
            ) : activeTab === 'compare' ? (
              <CompareTab
                students={students}
                classList={classList}
                subjects={subjects}
                exams={exams}
              />
            ) : (
              <GradeEntryTab
                studentName={selectedStudent ?? ''}
                students={students}
                subjects={subjects}
                subjectMap={subjectMap}
                exams={filteredExams}
                examTypes={examTypes}
                currentGrades={grades}
                onSaved={reloadGrades}
                onExamCreated={handleRefreshExams}
              />
            )}
          </Suspense>
        </div>
      </main>
      {/* 紧凑布局: 学生列表抽屉（选一个学生即关） */}
      {compact && (
        <Sheet
          open={pickerOpen}
          title={t('page.academics.sidebar.title', '学生列表')}
          onClose={() => setPickerOpen(false)}
          scroll={false}
          testId="academics-student-sheet"
        >
          <StudentSidebar
            inSheet
            students={filteredStudents}
            classFilter={classFilter}
            onClassFilterChange={setClassFilter}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            activeClassList={activeClassList}
            classIdToName={classIdToName}
            selectedStudent={selectedStudent}
            onSelectStudent={(name) => {
              handleSelectStudent(name)
              setPickerOpen(false)
            }}
          />
        </Sheet>
      )}
    </div>
  )
}
