// =============================================================
// 班级管理页面 — 列表 / 新建 / 编辑 / 存档 / 恢复 / 删除
// 班级记录存于本地 SQLite，class_id 与 EAA 学生的 class_id 对齐。
// 存档：默认隐藏该班学生（在学生页），数据完整保留，可恢复。
// 删除：仅删本地记录，学生记录保留（变为未分班）。
// 编排层：组合数据 hook / 表单 hook / 操作 hook 与表格/弹层组件。
// =============================================================

import type { ClassEntity } from '@shared/types'
import { School } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { EmptyState } from '../../components/EmptyState'
import { PageHeader } from '../../components/PageHeader'
import { TableSkeleton } from '../../components/Skeleton'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { useCtxMenuAction } from '../../hooks/useCtxMenuAction'
import { useLocateTarget } from '../../hooks/useLocateTarget'
import { tr, useT } from '../../i18n'
import { btnStyle, cn } from '../../lib/ui-utils'
import { ClassProfile } from './ClassProfile'
import { ClassCard } from './components/ClassCard'
import { ClassFormDialog } from './components/ClassFormDialog'
import { ClassTable } from './components/ClassTable'
import { useClassActions } from './hooks/useClassActions'
import { useClassesData } from './hooks/useClassesData'
import { useClassForm } from './hooks/useClassForm'

export function ClassesPage() {
  const { t } = useT()
  // 紧凑布局: 一次只显示一栏 — 选了班级就整屏看详情, 返回键回到列表
  const compact = useCompactLayout()
  const { classes, allStudents, counts, loading, ready, loadClasses } = useClassesData()
  const [selectedClass, setSelectedClass] = useState<ClassEntity | null>(null)
  const [showArchived, setShowArchived] = useState(false)

  // 全局搜索(Ctrl+K)跳转: 班级列表加载完成后按 class_id 自动打开详情
  // (batch262:收进 useLocateTarget —— 列表成功拿到之前不消费参数)
  useLocateTarget({
    param: 'class_id',
    loading,
    ready,
    items: classes,
    match: (cls, targetId) => cls.class_id === targetId || cls.id === targetId,
    onLocate: (cls) => setSelectedClass(cls),
  })

  const {
    formOpen,
    editingId,
    form,
    setForm,
    saving,
    templateId,
    autoClassId,
    openCreate,
    openEdit,
    closeForm,
    applyTemplate,
    onNameChange,
    onGradeChange,
    onClassIdChange,
    handleSave,
  } = useClassForm(classes, loadClasses)

  const {
    actionMessage,
    confirmState,
    setConfirmState,
    handleArchive,
    handleRestore,
    handleDelete,
  } = useClassActions(counts, loadClasses)

  const activeClasses = useMemo(() => classes.filter((c) => !c.archived), [classes])
  const archivedClasses = useMemo(() => classes.filter((c) => c.archived), [classes])
  const visibleClasses = showArchived ? classes : activeClasses

  // 班级详情面板的可分配班级列表 memo 化，避免每次渲染新建数组
  const assignableClasses = useMemo(
    () => classes.filter((c) => !c.archived && c.id !== selectedClass?.id),
    [classes, selectedClass?.id],
  )

  // 右键菜单模板 memo 化（避免每行每次渲染都 JSON.stringify）
  const buildClassCtxMenu = useCallback(
    (archived: boolean) =>
      JSON.stringify([
        { label: t('ctxMenu.viewDetails'), action: 'view' },
        { label: t('ctxMenu.edit'), action: 'edit' },
        archived
          ? { label: t('ctxMenu.restore'), action: 'restore' }
          : { label: t('ctxMenu.archive'), action: 'archive' },
        { label: t('ctxMenu.delete'), action: 'delete', variant: 'danger' },
      ]),
    [t],
  )

  // 组合框候选项
  // - 班级名称：预设 1班~20班，可下拉选也可自己输入
  // - 年级：从已有班级派生去重，便于复用
  // 20 条字符串,直接每次渲染重建(随语言切换天然重算),不值得 memo
  const nameOptions = Array.from({ length: 20 }, (_, i) =>
    tr('page.classes.nameSuggestion', { n: i + 1 }),
  )
  const gradeOptions = useMemo(
    () => Array.from(new Set(classes.map((c) => c.grade).filter((v): v is string => !!v))),
    [classes],
  )

  // 班级编号自动生成逻辑已提取到 class-id.ts（gradeToNumber/classNoFromName/computeAutoClassId）

  // 右键菜单事件处理(useCtxMenuAction 渲染期 ref 同步,classes 等依赖变化无需重绑监听器)
  useCtxMenuAction('data-ctx-class-id', (action, classId) => {
    const cls = classes.find((c) => c.id === classId)
    if (!cls) return
    if (action === 'view') setSelectedClass(cls)
    else if (action === 'edit') openEdit(cls)
    else if (action === 'archive') handleArchive(cls)
    else if (action === 'restore') handleRestore(cls)
    else if (action === 'delete') handleDelete(cls)
  })

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* 顶部标题栏 */}
      <PageHeader
        title={t('page.classes.title')}
        subtitle={t('page.classes.subtitle')}
        actions={
          <>
            {archivedClasses.length > 0 && (
              <label className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(e) => setShowArchived(e.target.checked)}
                  className="accent-blue-500"
                />
                {t('page.classes.showArchived')}
                <span className="text-gray-400">({archivedClasses.length})</span>
              </label>
            )}
            <button
              type="button"
              onClick={loadClasses}
              aria-label={t('common.refresh')}
              className={btnStyle('ghost')}
            >
              {t('common.refresh')}
            </button>
            <button
              type="button"
              onClick={openCreate}
              aria-label={t('page.classes.add')}
              className={btnStyle('primary')}
            >
              + {t('page.classes.add')}
            </button>
          </>
        }
      />

      {/* 操作反馈 */}
      {actionMessage && (
        <div className="flex-shrink-0 px-6 py-1.5 text-xs text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/20">
          {actionMessage}
        </div>
      )}

      {/* 内容区：左侧班级列表 + 右侧班级详情（点击行打开） */}
      <div className="flex-1 flex overflow-hidden">
        {(!compact || !selectedClass) && (
          <div
            className={cn(
              'overflow-auto transition-all duration-300 min-w-0',
              compact
                ? 'w-full py-3'
                : selectedClass
                  ? 'w-[45%] border-r border-gray-200 dark:border-white/[0.06] px-6 py-4'
                  : 'w-full px-6 py-4',
            )}
            data-testid={compact ? 'class-list-pane' : undefined}
          >
            {loading ? (
              <TableSkeleton rows={6} cols={4} />
            ) : visibleClasses.length === 0 ? (
              <EmptyState
                icon={<School className="h-6 w-6" />}
                title={t('page.classes.empty')}
                description={t('page.classes.emptyDesc')}
              />
            ) : compact ? (
              // 手机上 7 列加三个行内按钮放不下: 一行一张卡片
              <div data-testid="class-card-list">
                {visibleClasses.map((c) => (
                  <ClassCard
                    key={c.id}
                    classEntity={c}
                    counts={counts}
                    buildCtxMenu={buildClassCtxMenu}
                    onSelect={setSelectedClass}
                    onEdit={openEdit}
                    onArchive={handleArchive}
                    onRestore={handleRestore}
                    onDelete={handleDelete}
                  />
                ))}
              </div>
            ) : (
              <ClassTable
                classes={visibleClasses}
                counts={counts}
                selectedClassId={selectedClass?.id}
                buildCtxMenu={buildClassCtxMenu}
                onSelect={setSelectedClass}
                onEdit={openEdit}
                onArchive={handleArchive}
                onRestore={handleRestore}
                onDelete={handleDelete}
              />
            )}
          </div>
        )}

        {/* 右侧：班级详情面板 */}
        {selectedClass && (
          <div
            className={cn('flex flex-col overflow-hidden min-w-0', compact ? 'w-full' : 'w-[55%]')}
            data-testid={compact ? 'class-profile-pane' : undefined}
          >
            <ClassProfile
              key={selectedClass.id}
              classEntity={selectedClass}
              allStudents={allStudents}
              allClasses={assignableClasses}
              onClose={() => setSelectedClass(null)}
              onRefresh={loadClasses}
            />
          </div>
        )}
      </div>

      {/* 新建/编辑弹层：点击遮罩空白处关闭 */}
      {formOpen && (
        <ClassFormDialog
          classes={classes}
          editingId={editingId}
          form={form}
          saving={saving}
          templateId={templateId}
          autoClassId={autoClassId}
          nameOptions={nameOptions}
          gradeOptions={gradeOptions}
          onClose={closeForm}
          onApplyTemplate={applyTemplate}
          onClassIdChange={onClassIdChange}
          onNameChange={onNameChange}
          onGradeChange={onGradeChange}
          onTeacherChange={(v) => setForm((f) => ({ ...f, teacher: v }))}
          onNoteChange={(v) => setForm((f) => ({ ...f, note: v }))}
          onSave={handleSave}
        />
      )}

      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        variant={confirmState.variant}
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((prev) => ({ ...prev, open: false }))}
      />
    </div>
  )
}
