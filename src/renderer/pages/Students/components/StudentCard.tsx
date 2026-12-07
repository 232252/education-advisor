// =============================================================
// 学生卡片 — 紧凑布局（手机）下替代 9 列表格
// 桌面上表格一屏能看全; 窄屏放不下, 改成一行一张的卡片: 姓名 / 班级 / 分数 / 变化 / 风险。
// 查看详情 = 点卡片; 删除 = 卡片右上角「更多」或长按, 走与桌面右键同一份菜单。
// =============================================================

import type { EAAStudent } from '@shared/types'
import { type MouseEvent, memo, useRef } from 'react'
import { openContextMenuFor } from '../../../components/ContextMenu'
import { useT } from '../../../i18n'
import { cn, riskColor } from '../../../lib/ui-utils'

interface StudentCardProps {
  student: EAAStudent
  isSelectMode: boolean
  isChecked: boolean
  classNameLabel: string | null
  ctxMenuJson: string
  onSelect: (s: EAAStudent) => void
  onToggleCheck: (name: string) => void
}

function deltaClass(delta: number): string {
  if (delta > 0) return 'text-green-600 dark:text-green-400'
  if (delta < 0) return 'text-red-500 dark:text-red-400'
  return 'text-gray-400 dark:text-gray-500'
}

export const StudentCard = memo(function StudentCard({
  student: s,
  isSelectMode,
  isChecked,
  classNameLabel,
  ctxMenuJson,
  onSelect,
  onToggleCheck,
}: StudentCardProps) {
  const { t } = useT()
  const rootRef = useRef<HTMLDivElement>(null)
  const activate = () => (isSelectMode ? onToggleCheck(s.name) : onSelect(s))
  const onMore = (e: MouseEvent<HTMLButtonElement>) => {
    // 不让这次点击冒泡到卡片 (否则会直接进档案)
    e.stopPropagation()
    if (rootRef.current) openContextMenuFor(rootRef.current, e.currentTarget)
  }
  const tags = [...s.groups, ...s.roles]
  return (
    <div
      ref={rootRef}
      // 整张卡片是一个按钮: 平时打开档案, 选择模式下点了即勾选 (勾选状态由里面的复选框表达)
      role="button"
      aria-label={s.name}
      tabIndex={0}
      data-testid="student-card"
      data-ctx-menu={ctxMenuJson}
      data-ctx-student-name={s.name}
      onClick={activate}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          activate()
        }
      }}
      className={cn(
        'mx-3 mb-2 cursor-pointer rounded-xl border bg-white p-3 transition-colors active:bg-gray-50 dark:bg-surface-primary dark:active:bg-white/[0.04]',
        isSelectMode && isChecked
          ? 'border-blue-400 bg-blue-600/10 dark:bg-blue-500/10'
          : 'border-gray-200/80 dark:border-white/[0.08]',
      )}
    >
      <div className="flex items-start gap-2">
        {isSelectMode && (
          <input
            type="checkbox"
            checked={isChecked}
            onChange={() => onToggleCheck(s.name)}
            onClick={(e) => e.stopPropagation()}
            className="mt-1 h-5 w-5 flex-shrink-0 cursor-pointer accent-blue-500"
            aria-label={s.name}
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-base font-medium text-gray-900 dark:text-white">
              {s.name}
            </span>
            {s.class_id ? (
              <span className="min-w-0 truncate rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600 dark:bg-surface-elevated dark:text-gray-300">
                {classNameLabel ?? s.class_id}
              </span>
            ) : (
              <span className="text-xs text-gray-300 dark:text-gray-600">
                {t('page.students.unassignedClass', '未分班')}
              </span>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
            <span>
              {t('page.students.scoreLabel', '分数')}:{' '}
              <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
                {s.score.toFixed(1)}
              </span>
            </span>
            <span className={cn('font-mono', deltaClass(s.delta))}>
              {s.delta > 0 ? '+' : ''}
              {s.delta.toFixed(1)}
            </span>
            <span className={riskColor(s.risk)}>
              {t('page.students.riskLabel', '风险')}: {s.risk}
            </span>
            <span>
              {s.events_count} {t('page.students.eventsUnit', '事件')}
            </span>
          </div>
          {tags.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {s.groups.map((g) => (
                <span
                  key={`g-${g}`}
                  className="rounded bg-gray-200 px-1.5 py-0.5 text-[11px] text-gray-600 dark:bg-surface-elevated dark:text-gray-300"
                >
                  {g}
                </span>
              ))}
              {s.roles.map((r) => (
                <span
                  key={`r-${r}`}
                  className="rounded bg-blue-500/20 px-1.5 py-0.5 text-[11px] text-blue-600 dark:text-blue-400"
                >
                  {r}
                </span>
              ))}
            </div>
          )}
        </div>
        {!isSelectMode && (
          <button
            type="button"
            onClick={onMore}
            aria-label={t('common.moreActions', '更多操作')}
            className="-mr-1 -mt-1 inline-flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-white/[0.06] dark:hover:text-gray-200"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="currentColor"
              className="h-5 w-5"
              aria-hidden
            >
              <circle cx="12" cy="5" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="12" cy="19" r="1.8" />
            </svg>
          </button>
        )}
      </div>
    </div>
  )
})
