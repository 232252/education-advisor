// =============================================================
// HistoryPanel — 台账变更历史 + 撤销入口 + 导出入口
//
// 数据来自 lab:changes（Rust `lab changes --limit N`），只含元信息：
// 整条 changes 链的 before/after 是两份完整台账快照，全量返回会随历史线性膨胀。
//
// 撤销语义由 Rust 判定，UI 只做提前禁用（不猜）：
//   - 只能撤销「最近一次未撤销」的变更 → 只有最新的 undoneBy=null 那条可点
//   - 不能撤销 undo 记录本身 → 若最新未撤销的是 undo，则整体不可撤销
// =============================================================

import type { LabChangeSummary } from '@shared/api/lab'
import { Download, History, Undo2 } from 'lucide-react'
import { useMemo } from 'react'
import { Button } from '../../components/Button'
import { useT } from '../../i18n'
import { cn } from '../../lib/ui-utils'

interface HistoryPanelProps {
  /** 时间倒序（最新在前） */
  changes: LabChangeSummary[]
  busy: boolean
  onUndo: (change: LabChangeSummary) => void
  onExport: () => void
}

export function HistoryPanel({ changes, busy, onUndo, onExport }: HistoryPanelProps) {
  const { t } = useT()

  // 与 Rust 的 `rposition(undone_by.is_none())` 同一口径：最新一条未撤销的记录。
  const latestActive = useMemo(() => changes.find((change) => change.undoneBy === null), [changes])
  const undoable = latestActive && latestActive.kind !== 'undo' ? latestActive : null

  return (
    <section className="rounded-2xl border border-gray-200/80 dark:border-white/[0.07] bg-white dark:bg-surface-tertiary p-4 space-y-3">
      <div className="flex items-center gap-2">
        <History className="h-4 w-4 text-cyan-600 dark:text-cyan-400" />
        <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          {t('page.lab.history.title', '变更历史')}
        </h2>
      </div>
      <p className="text-[11px] text-gray-400">
        {t('page.lab.history.hint', '记录本机台账的每一次写入。撤销只针对最近一次未撤销的变更。')}
      </p>

      <Button
        variant="secondary"
        size="sm"
        fullWidth
        icon={<Download className="h-4 w-4" />}
        loading={busy}
        disabled={busy}
        onClick={onExport}
        data-testid="lab-export"
      >
        {t('page.lab.history.export', '导出台账 JSON')}
      </Button>

      {changes.length === 0 ? (
        <p className="rounded-xl border border-dashed border-gray-200 dark:border-white/10 px-3 py-5 text-center text-xs text-gray-400">
          {t('page.lab.history.empty', '还没有任何变更')}
        </p>
      ) : (
        <ul
          className="ea-scroll-box max-h-64 space-y-1.5 overflow-auto"
          data-testid="lab-history-list"
        >
          {changes.map((change) => {
            const isUndone = change.undoneBy !== null
            const canUndo = undoable?.id === change.id
            return (
              <li
                key={change.id}
                data-testid={`lab-change-${change.id}`}
                className={cn(
                  'flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs',
                  isUndone
                    ? 'border-gray-100 dark:border-white/[0.04] opacity-60'
                    : 'border-gray-100 dark:border-white/[0.06]',
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-gray-700 dark:text-gray-200">
                      {t(`page.lab.history.kind.${change.kind}`, change.kind)}
                    </span>
                    {isUndone && (
                      <span className="rounded bg-gray-500/10 px-1.5 py-0.5 text-[10px] text-gray-500">
                        {t('page.lab.history.undone', '已撤销')}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-gray-400">
                    {t('page.lab.history.revision', '版本 {base} → {result}')
                      .replace('{base}', String(change.baseRevision))
                      .replace('{result}', String(change.resultRevision))}
                    {' · '}
                    {change.operator}
                    {' · '}
                    {change.timestamp}
                  </p>
                </div>
                {canUndo && (
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-label={t('page.lab.history.undo', '撤销')}
                    onClick={() => onUndo(change)}
                    disabled={busy}
                    data-testid="lab-undo"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {changes.length > 0 && !undoable && (
        <p className="text-[11px] text-gray-400">
          {t('page.lab.history.undoOnlyLatest', '只能撤销最近一次未撤销的变更')}
        </p>
      )}
    </section>
  )
}
