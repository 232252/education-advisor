// =============================================================
// ProviderFoldRow — 服务商列表里的折叠行:「未配置的服务商（N）」
// 「全部」里默认把没配密钥的折在它后面,点开才列全(折谁见 providers-filter.splitUnconfigured,
// 什么时候折见 ModelsPage)。点开以后它留在原处当这一组的头,再点收起。
// =============================================================

import { memo } from 'react'
import { tr } from '../../../i18n'
import { cn } from '../../../lib/ui-utils'

interface ProviderFoldRowProps {
  /** 折在后面的家数 */
  count: number
  /** 现在是点开的 */
  open: boolean
  /** 手机上给到 40px 的最小高度(ADR 0015) */
  compact?: boolean
  onToggle: () => void
}

export const ProviderFoldRow = memo(function ProviderFoldRow({
  count,
  open,
  compact = false,
  onToggle,
}: ProviderFoldRowProps) {
  const label = tr('page.models.list.unconfiguredFold', { count }, '未配置的服务商 ({count})')
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      data-testid="provider-fold"
      className={cn(
        'flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium text-gray-700 transition-colors hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-white/[0.04]',
        compact && 'min-h-10',
      )}
    >
      <span>{label}</span>
      <svg
        className={cn(
          'h-4 w-4 shrink-0 text-gray-600 transition-transform dark:text-gray-400',
          open && 'rotate-180',
        )}
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        aria-hidden="true"
      >
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
      </svg>
    </button>
  )
})
