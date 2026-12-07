// =============================================================
// 班级卡片 — 紧凑布局（手机）下替代 7 列表格
// 桌面上表格够宽; 窄屏上 7 列加三个行内按钮挤不下, 改成一行一张的卡片。
// 点卡片进详情; 行内按钮（编辑 / 存档或恢复 / 删除）与桌面表格同一批回调。
// =============================================================

import type { ClassEntity } from '@shared/types'
import { Button } from '../../../components/Button'
import { tr, useT } from '../../../i18n'
import { cn } from '../../../lib/ui-utils'
import type { ClassCountMap } from '../hooks/useClassesData'

interface ClassCardProps {
  classEntity: ClassEntity
  counts: ClassCountMap
  buildCtxMenu: (archived: boolean) => string
  onSelect: (c: ClassEntity) => void
  onEdit: (c: ClassEntity) => void
  onArchive: (c: ClassEntity) => void
  onRestore: (c: ClassEntity) => void
  onDelete: (c: ClassEntity) => void
}

export function ClassCard({
  classEntity: c,
  counts,
  buildCtxMenu,
  onSelect,
  onEdit,
  onArchive,
  onRestore,
  onDelete,
}: ClassCardProps) {
  const { t } = useT()
  const meta = [c.grade, c.teacher].filter(Boolean).join(' · ')
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={c.name}
      data-testid="class-card"
      data-ctx-menu={buildCtxMenu(c.archived)}
      data-ctx-class-id={c.id}
      onClick={() => onSelect(c)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(c)
        }
      }}
      className={cn(
        'mx-3 mb-2 cursor-pointer rounded-xl border bg-white p-3 transition-colors active:bg-gray-50 dark:bg-surface-primary dark:active:bg-white/[0.04]',
        c.archived
          ? 'border-gray-200/80 opacity-70 dark:border-white/[0.08]'
          : 'border-gray-200/80 dark:border-white/[0.08]',
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-base font-medium text-gray-900 dark:text-white">
          {c.name}
        </span>
        {c.archived ? (
          <span className="flex-shrink-0 rounded bg-gray-200 px-2 py-0.5 text-xs text-gray-500 dark:bg-surface-elevated dark:text-gray-400">
            {t('page.classes.status.archived')}
          </span>
        ) : (
          <span className="flex-shrink-0 rounded bg-green-100 px-2 py-0.5 text-xs text-green-700 dark:bg-green-900/30 dark:text-green-400">
            {t('page.classes.status.active')}
          </span>
        )}
      </div>
      <div className="mt-1 truncate font-mono text-xs text-gray-600 dark:text-gray-300">
        {c.class_id}
        {meta && <span className="font-sans text-gray-500 dark:text-gray-400"> · {meta}</span>}
      </div>
      <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
        {tr('page.classes.profile.studentCount', { 0: String(counts[c.class_id] ?? 0) })}
      </div>
      <div
        className="-mx-1 mt-2 flex flex-wrap items-center gap-1"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <Button variant="secondary" size="sm" onClick={() => onEdit(c)}>
          {t('page.classes.edit')}
        </Button>
        {c.archived ? (
          <Button variant="ghost" size="sm" onClick={() => onRestore(c)}>
            {t('page.classes.restore')}
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => onArchive(c)}>
            {t('page.classes.archive')}
          </Button>
        )}
        <Button variant="danger" size="sm" onClick={() => onDelete(c)}>
          {t('page.classes.delete')}
        </Button>
      </div>
    </div>
  )
}
