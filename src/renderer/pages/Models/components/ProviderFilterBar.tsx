// =============================================================
// ProviderFilterBar — 服务商列表上面的筛选条(全部 / 已配置 / 未配置 / 已隐藏)
// 以前的「已隐藏」是一张单独的列表;现在隐藏只是列表的一种筛选。
// =============================================================

import { tr, useT } from '../../../i18n'
import { btnStyle, cn } from '../../../lib/ui-utils'
import type { ProviderFilter } from '../lib/providers-filter'

const FILTERS: readonly ProviderFilter[] = ['all', 'configured', 'unconfigured', 'hidden']

interface ProviderFilterBarProps {
  counts: Record<ProviderFilter, number>
  filter: ProviderFilter
  onChange: (filter: ProviderFilter) => void
}

export function ProviderFilterBar({ counts, filter, onChange }: ProviderFilterBarProps) {
  const { t } = useT()
  const label = (item: ProviderFilter): string => {
    const count = String(counts[item])
    switch (item) {
      case 'all':
        return tr('page.models.filter.all', { count }, '全部 ({count})')
      case 'configured':
        return tr('page.models.section.configured', { count }, '已配置 ({count})')
      case 'unconfigured':
        return tr('page.models.section.unconfigured', { count }, '未配置 ({count})')
      default:
        return tr('page.models.hidden.title', { count }, '已隐藏 ({count})')
    }
  }
  return (
    <div
      role="tablist"
      aria-label={t('page.models.filter.label', '服务商筛选')}
      className="flex flex-wrap gap-2"
    >
      {FILTERS.map((item) => (
        <button
          type="button"
          key={item}
          role="tab"
          aria-selected={filter === item}
          onClick={() => onChange(item)}
          className={cn(btnStyle(filter === item ? 'primary' : 'secondary'), 'text-xs')}
        >
          {label(item)}
        </button>
      ))}
    </div>
  )
}
