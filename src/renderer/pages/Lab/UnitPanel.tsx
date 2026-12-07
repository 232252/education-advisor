import type { LabItem, LabUnit } from '@shared/api/lab'
import { Archive, Box, ChevronDown, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../../components/Button'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { useT } from '../../i18n'
import { cn } from '../../lib/ui-utils'
import { ItemForm } from './ItemForm'

interface UnitPanelProps {
  units: LabUnit[]
  selectedUnitId: string
  editor: LabItem | 'new' | null
  search: string
  busy: boolean
  onSelect: (id: string) => void
  onAdd: () => void
  onEdit: (item: LabItem) => void
  onCancelEdit: () => void
  onSave: (item: LabItem) => Promise<void>
  onDelete: (item: LabItem) => void
}

export function UnitPanel({
  units,
  selectedUnitId,
  editor,
  search,
  busy,
  onSelect,
  onAdd,
  onEdit,
  onCancelEdit,
  onSave,
  onDelete,
}: UnitPanelProps) {
  const { t } = useT()
  // 紧凑布局: 编辑/删除按钮与柜体切换按钮加高到手指点得中
  const compact = useCompactLayout()
  const selected = units.find((unit) => unit.id === selectedUnitId) ?? units[0]
  const query = search.trim().toLocaleLowerCase()
  const [showMissing, setShowMissing] = useState(false)
  // Rust 的 item_mutation 在柜体没有 layer 时直接报错；提前禁用并说明原因。
  const hasLayers = (selected?.layers.length ?? 0) > 0

  return (
    <section className="min-w-0 rounded-2xl border border-gray-200/80 dark:border-white/[0.07] bg-white dark:bg-surface-tertiary overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 dark:border-white/[0.06] px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
            {t('page.lab.units', '柜体与器材')}
          </h2>
          <p className="mt-0.5 text-[11px] text-gray-400">
            {t('page.lab.unitsHint', '按分层查看，修改保存后刷新台账')}
          </p>
        </div>
        <Button
          size="sm"
          icon={<Plus className="h-4 w-4" />}
          onClick={onAdd}
          disabled={!selected || busy || !hasLayers}
          title={
            hasLayers
              ? undefined
              : t('page.lab.layers.needLayers', '这个柜体还没有分层，请先通过 JSON 导入完整结构')
          }
        >
          {t('page.lab.item.add', '新增器材')}
        </Button>
      </div>
      {units.length === 0 ? (
        <div className="p-8 text-center">
          <Archive className="mx-auto h-9 w-9 text-gray-300 dark:text-gray-600" />
          <p className="mt-3 text-sm text-gray-500 dark:text-gray-400">
            {t('page.lab.units.empty', '这个房间还没有柜体，请先通过 JSON 导入台账')}
          </p>
        </div>
      ) : (
        <>
          <div className="flex gap-1.5 overflow-x-auto border-b border-gray-100 dark:border-white/[0.06] px-4 py-2">
            {units.map((unit) => (
              <button
                key={unit.id}
                type="button"
                onClick={() => onSelect(unit.id)}
                className={cn(
                  'shrink-0 rounded-lg px-3 text-xs font-medium transition-colors',
                  compact ? 'min-h-10' : 'py-1.5',
                  selected?.id === unit.id
                    ? 'bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
                    : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-white/[0.05]',
                )}
              >
                {unit.code || unit.name || unit.id}
              </button>
            ))}
          </div>
          {selected && (
            <div className="p-4 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-gray-900 dark:text-white">
                    {selected.name || selected.code || selected.id}
                  </h3>
                  <p className="mt-0.5 text-xs text-gray-400">
                    {[selected.category, selected.kind, selected.status]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                {!!selected.missingFields.length && (
                  <div className="flex flex-col items-end gap-1">
                    <button
                      type="button"
                      onClick={() => setShowMissing((value) => !value)}
                      aria-expanded={showMissing}
                      data-testid="lab-missing-toggle"
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2.5 text-[11px] text-amber-600 dark:text-amber-400',
                        compact ? 'min-h-9' : 'py-1',
                      )}
                    >
                      {t('page.lab.missingFields', '待补 {n} 项').replace(
                        '{n}',
                        String(selected.missingFields.length),
                      )}
                      <ChevronDown
                        className={cn('h-3 w-3 transition-transform', showMissing && 'rotate-180')}
                      />
                    </button>
                    {showMissing && (
                      <ul
                        className="max-w-[16rem] space-y-0.5 text-right text-[11px] text-amber-600 dark:text-amber-400"
                        data-testid="lab-missing-list"
                      >
                        {selected.missingFields.map((field) => (
                          <li key={field}>{field}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
              {editor && (
                <ItemForm
                  key={editor === 'new' ? 'new' : editor.id}
                  item={editor === 'new' ? undefined : editor}
                  busy={busy}
                  onCancel={onCancelEdit}
                  onSubmit={onSave}
                />
              )}
              {selected.layers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-gray-200 dark:border-white/10 p-6 text-center text-xs text-gray-400">
                  {t('page.lab.layers.empty', '这个柜体还没有分层')}
                </div>
              ) : (
                [...selected.layers]
                  .sort((a, b) => a.order - b.order)
                  .map((layer) => {
                    const items = layer.items.filter(
                      (item) =>
                        !query ||
                        item.name.toLocaleLowerCase().includes(query) ||
                        item.spec.toLocaleLowerCase().includes(query),
                    )
                    if (query && items.length === 0) return null
                    return (
                      <div
                        key={layer.id}
                        className="rounded-xl border border-gray-100 dark:border-white/[0.06]"
                      >
                        <div className="flex items-center gap-2 border-b border-gray-100 dark:border-white/[0.06] px-3 py-2 text-xs font-medium text-gray-500 dark:text-gray-400">
                          <Box className="h-3.5 w-3.5" />
                          {layer.name || layer.id}
                          <span className="ml-auto text-gray-300 dark:text-gray-600">
                            {items.length}
                          </span>
                        </div>
                        {items.length === 0 ? (
                          <p className="px-3 py-4 text-xs text-gray-400">
                            {t('page.lab.items.empty', '这一层暂无器材')}
                          </p>
                        ) : (
                          <ul className="divide-y divide-gray-100 dark:divide-white/[0.05]">
                            {items.map((item) => (
                              <li key={item.id} className="flex items-center gap-3 px-3 py-2.5">
                                <span
                                  className={cn(
                                    'h-2 w-2 shrink-0 rounded-full',
                                    item.status === 'ok' ? 'bg-emerald-500' : 'bg-amber-500',
                                  )}
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-baseline gap-x-2">
                                    <span className="text-sm font-medium text-gray-800 dark:text-gray-100">
                                      {item.name}
                                    </span>
                                    <span className="text-xs text-gray-500 dark:text-gray-400">
                                      {item.quantity} {item.unit}
                                    </span>
                                  </div>
                                  {(item.spec || item.note) && (
                                    <p
                                      className="mt-0.5 truncate text-[11px] text-gray-400"
                                      title={item.spec || item.note}
                                    >
                                      {[item.spec, item.note].filter(Boolean).join(' · ')}
                                    </p>
                                  )}
                                </div>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  aria-label={`${t('page.lab.item.edit', '编辑器材')} ${item.name}`}
                                  onClick={() => onEdit(item)}
                                  disabled={busy}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  aria-label={`${t('common.delete', '删除')} ${item.name}`}
                                  onClick={() => onDelete(item)}
                                  disabled={busy}
                                >
                                  <Trash2 className="h-3.5 w-3.5 text-red-500" />
                                </Button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )
                  })
              )}
              {query &&
                !selected.layers.some((layer) =>
                  layer.items.some(
                    (item) =>
                      item.name.toLocaleLowerCase().includes(query) ||
                      item.spec.toLocaleLowerCase().includes(query),
                  ),
                ) && (
                  <div className="rounded-xl bg-gray-50 dark:bg-white/[0.03] px-4 py-7 text-center">
                    <Search className="mx-auto h-6 w-6 text-gray-300" />
                    <p className="mt-2 text-xs text-gray-400">
                      {t('page.lab.search.noItems', '当前柜体没有匹配的器材')}
                    </p>
                  </div>
                )}
            </div>
          )}
        </>
      )}
    </section>
  )
}
