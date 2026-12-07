// =============================================================
// 任务卡片 — 开关/立即执行/编辑/删除 + 展开显示 prompt
// =============================================================

import type { AgentListItem, CronTask } from '@shared/types'
import { memo } from 'react'
import { btnStyle, cn, formatDateTime } from '../../../lib/ui-utils'
import { ToggleSwitch } from '../../Settings/components/ToggleSwitch'
import { canDeleteTask, cronStatusColor, cronStatusKey, isAutoTask } from '../lib/scheduler-utils'

interface TaskCardProps {
  task: CronTask
  agents: AgentListItem[]
  selected: boolean
  onSelect: () => void
  onToggle: (id: string, enabled: boolean) => void
  onRunNow: (id: string) => void
  onRemove: (id: string) => void
  onEdit: (id: string) => void
  /**
   * 紧凑布局: 展开区里多一个「执行日志」按钮 (桌面上日志常驻右侧, 不需要)。
   */
  onShowLogs?: () => void
}

export const TaskCard = memo(function TaskCard({
  task,
  agents,
  selected,
  onSelect,
  onToggle,
  onRunNow,
  onRemove,
  onEdit,
  onShowLogs,
}: TaskCardProps) {
  const { t } = useT()
  // 紧凑布局: 三个操作按钮换到第二行, 不和名称、状态挤在一行里
  const compact = useCompactLayout()
  const agent = agents.find((a) => a.id === task.agentId)

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
      className={`bg-gray-50 border rounded-xl px-4 py-3 cursor-pointer transition-colors dark:bg-surface-tertiary
        ${selected ? 'border-blue-500' : 'border-gray-200 dark:border-white/[0.06] hover:border-gray-300 dark:hover:border-white/[0.1]'}`}
    >
      <div className={compact ? 'flex flex-wrap items-center gap-3' : 'flex items-center gap-3'}>
        {/* 开关 */}
        {/* onClickCapture: 卡片本身可点击,开关点击需阻止冒泡 */}
        <span onClickCapture={(e) => e.stopPropagation()}>
          <ToggleSwitch
            size="sm"
            checked={task.enabled}
            label={
              task.enabled
                ? t('page.scheduler.task.disable', '停用任务')
                : t('page.scheduler.task.enable', '启用任务')
            }
            onChange={(v) => onToggle(task.id, v)}
          />
        </span>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className={`font-medium text-sm ${compact ? 'truncate' : 'whitespace-nowrap'}`}>
              {task.name}
            </span>
            {isAutoTask(task.id) && (
              <span className="text-[10px] bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-400 px-1.5 py-0.5 rounded whitespace-nowrap">
                {t('page.scheduler.task.auto')}
              </span>
            )}
          </div>
          <div className="text-xs text-gray-400 dark:text-gray-500 mt-0.5 flex items-center gap-2 min-w-0">
            <span className="truncate">{agent?.name ?? task.agentId}</span>
            <span className="text-gray-300 dark:text-gray-700">|</span>
            <code className="text-gray-500 dark:text-gray-400 whitespace-nowrap">
              {task.expression}
            </code>
          </div>
        </div>

        <div className="text-right flex-shrink-0">
          {task.lastStatus && cronStatusKey(task.lastStatus) && (
            <div className={`text-xs ${cronStatusColor(task.lastStatus)}`}>
              {t(cronStatusKey(task.lastStatus) as string)}
            </div>
          )}
          {task.lastRunAt && (
            <div className="text-[10px] text-gray-400 dark:text-gray-600 mt-0.5">
              {formatDateTime(task.lastRunAt)}
            </div>
          )}
        </div>

        <div className={compact ? 'flex w-full flex-wrap gap-2' : 'flex gap-1 flex-shrink-0'}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onRunNow(task.id)
            }}
            className={btnStyle('secondary')}
          >
            {t('page.scheduler.task.run')}
          </button>
          {!isAutoTask(task.id) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onEdit(task.id)
              }}
              className={btnStyle('secondary')}
            >
              {t('page.scheduler.task.edit')}
            </button>
          )}
          {canDeleteTask(task.id) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onRemove(task.id)
              }}
              className={btnStyle('danger')}
            >
              {t('page.scheduler.task.delete')}
            </button>
          )}
        </div>
      </div>

      {/* 展开显示 prompt */}
      {selected && (
        <div className="mt-3 pt-3 border-t border-gray-200 dark:border-white/[0.06]">
          <div className="text-xs text-gray-400 dark:text-gray-500 mb-1">
            {t('page.scheduler.card.promptLabel', '执行指令:')}
          </div>
          <div className="text-xs text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-surface-tertiary rounded px-3 py-2 font-mono">
            {task.prompt}
          </div>
          {onShowLogs && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onShowLogs()
              }}
              className={cn(btnStyle('secondary'), 'mt-2')}
              data-testid="task-show-logs"
            >
              {t('page.scheduler.log.show', '查看执行日志')}
            </button>
          )}
        </div>
      )}
    </div>
  )
})

import { useCompactLayout } from '../../../hooks/useCompactLayout'
import { useT } from '../../../i18n'
