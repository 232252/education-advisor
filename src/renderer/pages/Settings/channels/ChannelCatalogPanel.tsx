// =============================================================
// ChannelCatalogPanel — 全量渠道目录(只读)
//
// 数据源是 channels:list 的全量 manifest(含 QwenPaw 占位项),分组/搜索/
// 状态全部走 src/shared/channel-catalog 的纯函数,UI 不再硬编码第二份
// 频道列表。目录只做「让用户知道有什么、为什么没有」,不新增任何连接能力:
//   - dsh-im 接管渠道 → 引导回上面的 IM 插件
//   - enabled 本机渠道 → 展开对应配置卡
//   - comingSoon / later / unsupported → 说明状态,不可点
// =============================================================

import {
  type CatalogCardStatus,
  filterCatalogManifests,
  groupCatalogManifests,
  resolveCatalogStatus,
} from '@shared/channel-catalog'
import { isDshImChannel } from '@shared/dsh-im-channels'
import type { ChannelInstanceInfo } from '@shared/types'
import { ChevronDown, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import { ChannelBrandIcon } from '../../../components/channel/ChannelBrandIcon'
import { useT } from '../../../i18n'
import { cn, INPUT_BASE } from '../../../lib/ui-utils'

interface ChannelCatalogPanelProps {
  /** channels:list 的全量实例(含占位 manifest) */
  channels: ChannelInstanceInfo[]
  /** 「去配置」:由父组件展开对应本机渠道卡片 */
  onConfigure?: (channelId: string) => void
}

const STATUS_BADGE: Record<CatalogCardStatus, string> = {
  enabled: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  comingSoon: 'bg-gray-500/10 text-gray-500 dark:text-gray-400',
  later: 'bg-gray-500/10 text-gray-500 dark:text-gray-400',
  unsupported: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
}

export function ChannelCatalogPanel({ channels, onConfigure }: ChannelCatalogPanelProps) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})

  const manifests = useMemo(() => channels.map((info) => info.manifest), [channels])
  const buckets = useMemo(
    () => groupCatalogManifests(filterCatalogManifests(manifests, query)),
    [manifests, query],
  )

  if (channels.length === 0) return null

  return (
    <div className="mt-5">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        data-testid="channel-catalog-toggle"
        className="inline-flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
      >
        {t('settings.channels.more.toggle', '查看全部渠道目录')}
        <ChevronDown size={12} className={cn('transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div
          className="mt-2 rounded-xl border border-gray-200/70 dark:border-white/[0.06] bg-white dark:bg-surface-tertiary p-4 space-y-3"
          data-testid="channel-catalog-panel"
        >
          <p className="text-[11px] leading-relaxed text-gray-400 dark:text-gray-500">
            {t(
              'settings.channels.more.hint',
              '这里列出插件与本机渠道的完整目录。尚未实现的显示为敬请期待,不合规的显示原因。',
            )}
          </p>
          <label className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              className={cn(INPUT_BASE, 'pl-9')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('settings.channels.more.search', '搜索渠道')}
              aria-label={t('settings.channels.more.search', '搜索渠道')}
            />
          </label>

          {buckets.length === 0 ? (
            <p className="rounded-lg bg-gray-50 dark:bg-white/[0.03] px-3 py-4 text-center text-xs text-gray-400">
              {t('settings.channels.more.empty', '没有匹配的渠道')}
            </p>
          ) : (
            buckets.map(({ group, items }) => {
              const isCollapsed = collapsed[group.id] ?? group.collapsedByDefault === true
              return (
                <div key={group.id} className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsed((current) => ({ ...current, [group.id]: !isCollapsed }))
                    }
                    aria-expanded={!isCollapsed}
                    className="flex w-full items-center gap-1.5 text-left text-[10px] uppercase tracking-widest font-semibold text-gray-400 dark:text-gray-500"
                  >
                    {t(group.labelKey, group.labelDefault)}
                    <span className="text-gray-300 dark:text-gray-600">{items.length}</span>
                    <ChevronDown
                      size={11}
                      className={cn('transition-transform', isCollapsed && '-rotate-90')}
                    />
                  </button>
                  {!isCollapsed && (
                    <ul className="space-y-1.5">
                      {items.map((manifest) => {
                        const status = resolveCatalogStatus(manifest)
                        const imManaged = isDshImChannel(manifest.id)
                        return (
                          <li
                            key={manifest.id}
                            data-testid={`catalog-item-${manifest.id}`}
                            className="flex items-start gap-2.5 rounded-lg border border-gray-100 dark:border-white/[0.06] px-2.5 py-2"
                          >
                            <ChannelBrandIcon
                              channelId={manifest.id}
                              label={manifest.label}
                              icon={manifest.icon}
                              muted={status !== 'enabled'}
                              className="shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-medium text-gray-700 dark:text-gray-200">
                                  {manifest.label}
                                </span>
                                <span
                                  className={cn(
                                    'rounded px-1.5 py-0.5 text-[10px]',
                                    STATUS_BADGE[status],
                                  )}
                                >
                                  {t(`settings.channels.more.status.${status}`, status)}
                                </span>
                              </div>
                              <p className="mt-0.5 text-[11px] leading-relaxed text-gray-400">
                                {manifest.unsupportedReason ?? manifest.description}
                              </p>
                            </div>
                            {imManaged ? (
                              <span className="shrink-0 text-[10px] text-gray-400">
                                {t('settings.channels.more.imManaged', '在 IM 插件里登录')}
                              </span>
                            ) : status === 'enabled' ? (
                              <button
                                type="button"
                                onClick={() => onConfigure?.(manifest.id)}
                                className="shrink-0 text-[11px] text-blue-600 dark:text-blue-400 hover:underline"
                              >
                                {t('settings.channels.more.configure', '去配置')}
                              </button>
                            ) : null}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}
