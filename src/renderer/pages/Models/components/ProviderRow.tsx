// =============================================================
// ProviderRow — 服务商列表里的一行(点开在这行下面展开编辑卡)
// 以前是「已配置 / 未配置两组卡片」:这里改成一行一家,已配置的排在前面(排序在 providers-filter)。
// =============================================================

import type { ProviderInfo } from '@shared/types'
import { memo } from 'react'
import { tr, useT } from '../../../i18n'
import { cn } from '../../../lib/ui-utils'

interface ProviderRowProps {
  provider: ProviderInfo
  expanded: boolean
  /** 当前模型在这家服务商上 */
  isCurrentProvider?: boolean
  onExpand: (providerId: string) => void
}

export const ProviderRow = memo(function ProviderRow({
  provider: p,
  expanded,
  isCurrentProvider = false,
  onExpand,
}: ProviderRowProps) {
  const { t } = useT()
  return (
    <button
      type="button"
      data-testid={`provider-row-${p.id}`}
      onClick={() => onExpand(p.id)}
      aria-expanded={expanded}
      className={cn(
        'flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-100 dark:hover:bg-white/[0.04] transition-colors',
        expanded && 'bg-gray-100 dark:bg-white/[0.04]',
      )}
    >
      <span
        className={`w-2 h-2 rounded-full flex-shrink-0 ${p.hasApiKey ? 'bg-green-400' : 'bg-gray-400 dark:bg-gray-500'}`}
      />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-semibold text-base">{p.name}</span>
        <span className="break-all font-mono text-xs text-gray-400 dark:text-gray-500">{p.id}</span>
        {p.hasApiKey && (
          <span className="rounded-full bg-green-500/20 px-2 py-0.5 text-xs text-green-600 dark:text-green-400">
            {t('page.models.provider.configured')}
          </span>
        )}
        {isCurrentProvider && (
          <span className="rounded-full bg-blue-500/20 px-2 py-0.5 text-xs text-blue-600 dark:text-blue-400">
            {t('page.models.provider.isCurrent', '当前模型')}
          </span>
        )}
        {p.hasFreeModels && (
          <span className="rounded-full bg-blue-500/20 px-2 py-0.5 text-xs text-blue-600 dark:text-blue-400">
            {t('page.models.provider.hasFreeModels')}
          </span>
        )}
        {p.hidden && (
          <span className="rounded-full bg-gray-500/20 px-2 py-0.5 text-xs text-gray-500 dark:text-gray-400">
            {t('page.models.hidden.badge', '已隐藏')}
          </span>
        )}
      </span>
      <span className="flex flex-shrink-0 items-center gap-3 text-xs text-gray-500 dark:text-gray-400">
        <span className="whitespace-nowrap">
          {tr('page.models.provider.modelCount', { count: p.modelCount })}
        </span>
        <svg
          className={`w-4 h-4 text-gray-500 dark:text-gray-400 transition-transform ${expanded ? 'rotate-180' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </span>
    </button>
  )
})
