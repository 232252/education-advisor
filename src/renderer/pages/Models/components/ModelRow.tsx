// =============================================================
// ModelRow — 模型表里的一个模型(显示模式):桌面是一行,紧凑布局是一张卡片
// 自定义模型的编辑表单在 CustomModelRow。
// 「设为当前模型」由 ModelTable 给回调(写 dsh 的 agent-default-model);当前那一行只挂标记。
// =============================================================

import type { ModelInfo } from '@shared/types'
import { memo } from 'react'
import { useT } from '../../../i18n'
import { useThinkingLevelNames } from '../../../lib/thinking-level-names'
import { btnStyle, cn } from '../../../lib/ui-utils'
import { formatCost } from '../lib/format'

/** 格式化上下文窗口大小 */
export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(0)}K`
  return String(tokens)
}

export interface ModelRowProps {
  model: ModelInfo
  /** 这一行是不是当前模型 */
  isCurrent: boolean
  /** 写 dsh 的当前模型;不传就不出现「设为当前模型」 */
  onSetCurrent?: () => void
  onStartEdit?: () => void
  onDelete?: () => void
  /** 紧凑布局:渲染成卡片(表格在手机上放不下) */
  compact?: boolean
}

/** 这张表有几列:自定义模型的编辑行要按它合并单元格 */
export const MODEL_TABLE_COLUMNS = 9

export const ModelRow = memo(function ModelRow({
  model: m,
  isCurrent,
  onSetCurrent,
  onStartEdit,
  onDelete,
  compact = false,
}: ModelRowProps) {
  const { t } = useT()
  const levelName = useThinkingLevelNames()
  // 思考档位:只列这个模型支持的;不推理的模型写明;没有档位表(自定义)时无从判断
  const levels = m.reasoningLevels?.filter((level) => level !== 'off') ?? []
  const thinkingText = !m.supportsReasoning
    ? t('page.models.provider.thinkingNone', '不推理')
    : levels.length > 0
      ? levels.map(levelName).join(' / ')
      : '—'
  const setLabel = t('page.models.provider.setCurrent', '设为当前模型')
  const setCurrent = isCurrent ? (
    <span className="inline-flex items-center rounded-full bg-blue-500/20 px-2 py-0.5 text-xs whitespace-nowrap text-blue-800 dark:text-blue-300">
      {t('page.models.provider.isCurrent', '当前模型')}
    </span>
  ) : onSetCurrent ? (
    <button
      type="button"
      onClick={onSetCurrent}
      title={setLabel}
      className={cn(btnStyle('secondary'), 'text-xs whitespace-nowrap', compact && 'w-full')}
    >
      {setLabel}
    </button>
  ) : null
  const ability = (
    <>
      {m.supportsReasoning ? (
        <span
          className="text-blue-700 dark:text-blue-300"
          title={t('page.models.row.reasoningTitle', '支持推理')}
        >
          R
        </span>
      ) : (
        <span className="text-gray-600 dark:text-gray-400">-</span>
      )}
      {m.supportsImage && (
        <span
          className="text-purple-700 dark:text-purple-300"
          title={t('page.models.row.visionTitle', '接受图片输入')}
        >
          V
        </span>
      )}
    </>
  )
  const hasActions = Boolean(onStartEdit || onDelete)

  if (compact) {
    return (
      <li
        className={cn(
          'rounded-lg bg-gray-100 p-3 dark:bg-surface-tertiary',
          isCurrent && 'ring-1 ring-blue-400 dark:ring-blue-500/60',
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="break-words font-medium text-gray-700 dark:text-gray-200">{m.name}</div>
            <div className="break-all font-mono text-[10px] text-gray-600 dark:text-gray-400">
              {m.id}
            </div>
            {m.isCustom && (
              <span className="rounded bg-amber-500/20 px-1 text-[10px] text-amber-800 dark:text-amber-300">
                {t('page.models.row.custom', '自定义')}
              </span>
            )}
          </div>
          {setCurrent}
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-gray-600 dark:text-gray-400">
          <dt>{t('page.models.provider.thThinking', '思考档位')}</dt>
          <dd className="text-right text-gray-700 dark:text-gray-300">{thinkingText}</dd>
          <dt>{t('page.models.provider.thContext', '上下文')}</dt>
          <dd className="text-right font-mono text-gray-700 dark:text-gray-300">
            {formatContextWindow(m.contextWindow)}
          </dd>
          <dt>{t('page.models.provider.thMaxOutput', '最大输出')}</dt>
          <dd className="text-right font-mono text-gray-700 dark:text-gray-300">
            {formatContextWindow(m.maxOutputTokens)}
          </dd>
          <dt>{t('page.models.provider.thInputCost', '输入成本')}</dt>
          <dd className="text-right font-mono text-gray-700 dark:text-gray-300">
            {formatCost(m.costPerInputToken, m)}
          </dd>
          <dt>{t('page.models.provider.thOutputCost', '输出成本')}</dt>
          <dd className="text-right font-mono text-gray-700 dark:text-gray-300">
            {formatCost(m.costPerOutputToken, m)}
          </dd>
          <dt>{t('page.models.provider.thReasoning', '推理')}</dt>
          <dd className="text-right text-gray-700 dark:text-gray-300">{ability}</dd>
        </dl>
        {hasActions && (
          <div className="mt-2 flex flex-wrap gap-2">
            {onStartEdit && (
              <button
                type="button"
                onClick={onStartEdit}
                className={btnStyle('secondary')}
                title={t('page.models.row.editPropsTitle', '编辑属性')}
              >
                {t('page.models.row.edit', '编辑')}
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                onClick={onDelete}
                className={btnStyle('secondary')}
                title={t('page.models.row.delete', '删除')}
              >
                {t('page.models.row.delete', '删除')}
              </button>
            )}
          </div>
        )}
      </li>
    )
  }

  return (
    <tr
      className={cn(
        'border-b border-gray-100 dark:border-gray-800 hover:bg-gray-200/50 dark:hover:bg-gray-800/50 transition-colors',
        isCurrent && 'bg-blue-50/60 dark:bg-blue-900/20',
      )}
    >
      <td className="px-3 py-2">
        <div className="font-medium text-gray-700 dark:text-gray-200">{m.name}</div>
        <div className="text-gray-600 dark:text-gray-400 font-mono text-[10px]">{m.id}</div>
        <div className="text-gray-600 dark:text-gray-400 font-mono text-[10px]">{m.api}</div>
        {m.isCustom && (
          <span className="text-[10px] bg-amber-500/20 text-amber-800 dark:text-amber-300 px-1 rounded">
            {t('page.models.row.custom', '自定义')}
          </span>
        )}
      </td>
      <td className="px-3 py-2 text-xs text-gray-600 dark:text-gray-300 whitespace-nowrap">
        {thinkingText}
      </td>
      <td className="px-3 py-2 text-right font-mono text-gray-600 dark:text-gray-300">
        {formatContextWindow(m.contextWindow)}
      </td>
      <td className="px-3 py-2 text-right font-mono text-gray-600 dark:text-gray-300">
        {formatContextWindow(m.maxOutputTokens)}
      </td>
      <td className="px-3 py-2 text-right font-mono text-gray-600 dark:text-gray-300">
        {formatCost(m.costPerInputToken, m)}
      </td>
      <td className="px-3 py-2 text-right font-mono text-gray-600 dark:text-gray-300">
        {formatCost(m.costPerOutputToken, m)}
      </td>
      <td className="px-3 py-2 text-center">
        <span className="inline-flex items-center gap-1">{ability}</span>
      </td>
      <td className="px-3 py-2 text-center">{setCurrent}</td>
      {hasActions && (
        <td className="px-3 py-2 text-center">
          <div className="flex items-center justify-center gap-1">
            {onStartEdit && (
              <button
                type="button"
                onClick={onStartEdit}
                className="text-xs text-blue-700 hover:text-blue-800 dark:text-blue-300 dark:hover:text-blue-200 transition-colors"
                title={t('page.models.row.editPropsTitle', '编辑属性')}
              >
                {t('page.models.row.edit', '编辑')}
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                onClick={onDelete}
                className="text-xs text-red-700 hover:text-red-800 dark:text-red-300 dark:hover:text-red-200 transition-colors"
                title={t('page.models.row.delete', '删除')}
              >
                {t('page.models.row.delete', '删除')}
              </button>
            )}
          </div>
        </td>
      )}
    </tr>
  )
})
