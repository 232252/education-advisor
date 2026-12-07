// =============================================================
// providers-filter — 服务商列表「显示谁」的纯函数
// 一张列表 + 筛选条(全部 / 已配置 / 未配置 / 已隐藏)+ 搜索框。
// =============================================================

import { providerSearchAliases } from '@shared/provider-labels'
import type { ProviderInfo } from '@shared/types'

function matchesSearch(provider: ProviderInfo, searchTerm: string): boolean {
  const query = searchTerm.trim().toLowerCase()
  if (!query) return true
  const haystacks = [provider.name, provider.id, ...providerSearchAliases(provider.id)]
  return haystacks.some((text) => {
    const hay = text.toLowerCase()
    return hay.includes(query) || (text.length >= 2 && query.includes(hay))
  })
}

/** 服务商列表上的筛选条 */
export type ProviderFilter = 'all' | 'configured' | 'unconfigured' | 'hidden'

/**
 * 一张列表里按筛选条取要显示的服务商。
 * 已隐藏的只在「已隐藏」里出现;已配置的排在前面,组内保持目录顺序。
 * 搜索按 name / id / 别名匹配,不区分大小写。
 */
export function filterProviders(
  providers: ProviderInfo[],
  searchTerm: string,
  filter: ProviderFilter,
): ProviderInfo[] {
  const matched = providers.filter((p) => matchesSearch(p, searchTerm))
  const shown =
    filter === 'hidden'
      ? matched.filter((p) => p.hidden)
      : matched.filter(
          (p) => !p.hidden && (filter === 'all' || (filter === 'configured') === p.hasApiKey),
        )
  return shown.filter((p) => p.hasApiKey).concat(shown.filter((p) => !p.hasApiKey))
}

/** 筛选条上的数字:各有多少家(不看搜索词) */
export function countProviders(providers: ProviderInfo[]): Record<ProviderFilter, number> {
  const notHidden = providers.filter((p) => !p.hidden).length
  const configured = providers.filter((p) => !p.hidden && p.hasApiKey).length
  return {
    all: notHidden,
    configured,
    unconfigured: notHidden - configured,
    hidden: providers.length - notHidden,
  }
}
