// =============================================================
// GlobalSearchResults — 跨房间 / 跨柜体的器材命中列表
//
// 左侧导航的搜索只按「房间名或房间内有无命中」过滤房间，
// 柜体面板又只在当前选中柜体内过滤 —— 搜到器材后仍要逐个房间点进去找。
// 这里把全台账的命中直接列出来，点击即跳到对应房间与柜体。
// 纯前端：数据已在 LabPage 内存里，不发任何 IPC。
// =============================================================

import type { LabRoom, LabUnit } from '@shared/api/lab'
import { Search } from 'lucide-react'
import { useMemo } from 'react'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { useT } from '../../i18n'
import { cn } from '../../lib/ui-utils'

interface GlobalSearchResultsProps {
  query: string
  rooms: LabRoom[]
  units: LabUnit[]
  onJump: (roomId: string, unitId: string) => void
}

/** 命中上限：台账大了以后不做无限列表 */
const MAX_HITS = 50

export function GlobalSearchResults({ query, rooms, units, onJump }: GlobalSearchResultsProps) {
  const { t } = useT()
  const compact = useCompactLayout()
  const trimmed = query.trim().toLocaleLowerCase()

  const hits = useMemo(() => {
    if (!trimmed) return []
    const out: Array<{
      key: string
      roomId: string
      unitId: string
      roomName: string
      unitName: string
      layerName: string
      itemName: string
      spec: string
      quantity: number
      unit: string
    }> = []
    for (const room of rooms) {
      for (const unit of units) {
        if (unit.roomId !== room.id) continue
        for (const layer of unit.layers) {
          for (const item of layer.items) {
            if (
              item.name.toLocaleLowerCase().includes(trimmed) ||
              item.spec.toLocaleLowerCase().includes(trimmed)
            ) {
              out.push({
                key: `${room.id}/${unit.id}/${layer.id}/${item.id}`,
                roomId: room.id,
                unitId: unit.id,
                roomName: room.name || room.id,
                unitName: unit.code || unit.name || unit.id,
                layerName: layer.name || layer.id,
                itemName: item.name,
                spec: item.spec,
                quantity: item.quantity,
                unit: item.unit,
              })
              if (out.length >= MAX_HITS) return out
            }
          }
        }
      }
    }
    return out
  }, [trimmed, rooms, units])

  if (!trimmed) return null

  if (hits.length === 0) {
    return (
      <div
        className="rounded-2xl border border-gray-200/80 dark:border-white/[0.07] bg-white dark:bg-surface-tertiary px-4 py-6 text-center"
        data-testid="lab-global-search-empty"
      >
        <Search className="mx-auto h-6 w-6 text-gray-300" />
        <p className="mt-2 text-xs text-gray-400">
          {t('page.lab.search.noGlobalItems', '全台账没有匹配的器材')}
        </p>
      </div>
    )
  }

  return (
    <section
      className="rounded-2xl border border-gray-200/80 dark:border-white/[0.07] bg-white dark:bg-surface-tertiary p-4"
      data-testid="lab-global-search"
    >
      <p className="mb-2 text-xs font-medium text-gray-600 dark:text-gray-300">
        {t('page.lab.search.globalHits', '全台账命中 {n} 条').replace('{n}', String(hits.length))}
      </p>
      <ul className="ea-scroll-box max-h-56 space-y-1 overflow-auto">
        {hits.map((hit) => (
          <li key={hit.key}>
            <button
              type="button"
              onClick={() => onJump(hit.roomId, hit.unitId)}
              className={cn(
                'flex w-full flex-wrap items-baseline gap-x-2 rounded-lg px-2 text-left transition-colors hover:bg-gray-100 dark:hover:bg-white/[0.05]',
                compact ? 'min-h-11 py-2' : 'py-1.5',
              )}
            >
              <span className="text-sm font-medium text-gray-800 dark:text-gray-100">
                {hit.itemName}
              </span>
              <span className="text-xs text-gray-500 dark:text-gray-400">
                {hit.quantity} {hit.unit}
              </span>
              <span className="text-[11px] text-gray-400">
                {hit.roomName} › {hit.unitName} › {hit.layerName}
                {hit.spec ? ` · ${hit.spec}` : ''}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
