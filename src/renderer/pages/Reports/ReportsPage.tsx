// =============================================================
// 报告中心页面(R2-12) — 左列表 / 右 Markdown 预览 / 空态一键生成
// 消费 data_archive/agent_outputs/:周报/风险汇总/谈话计划等 agent 产物
// =============================================================

import type { ReportEntry } from '@shared/types/reports'
import { Download, FileText, Play, RefreshCw } from 'lucide-react'
import { useMemo } from 'react'
import { Button } from '../../components/Button'
import { EmptyState } from '../../components/EmptyState'
import { PageHeader } from '../../components/PageHeader'
import { Skeleton } from '../../components/Skeleton'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { useT } from '../../i18n'
import { cn, formatBytes, formatDateTime } from '../../lib/ui-utils'
import { LazyMarkdownReport } from './components/LazyMarkdownReport'
import { useReportsData } from './hooks/useReportsData'

export function ReportsPage() {
  const { t } = useT()
  const {
    entries,
    loading,
    error,
    selectedName,
    content,
    contentLoading,
    generating,
    downloading,
    select,
    closePreview,
    fetchList,
    generateNow,
    downloadSelected,
  } = useReportsData()

  // 紧凑布局: 一次只显示一栏 — 点开一份报告整屏阅读, 返回键回到列表
  const compact = useCompactLayout()
  const showPreview = !compact || Boolean(selectedName)
  const showList = !compact || !selectedName

  const sorted = useMemo(() => entries, [entries])

  return (
    <div className="h-full flex flex-col animate-fade-in">
      <PageHeader
        title={(compact && selectedName) || t('nav.reports', '报告中心')}
        subtitle={
          compact
            ? undefined
            : t(
                'page.reports.subtitle',
                'AI 生成的周报、风险汇总与谈话计划产物(每周五自动生成,可一键补跑)',
              )
        }
        onBack={compact && selectedName ? closePreview : undefined}
        actions={[
          ...(selectedName
            ? [
                <Button
                  type="button"
                  key="download"
                  onClick={() => void downloadSelected()}
                  disabled={downloading}
                  size="sm"
                >
                  <Download size={13} />
                  {downloading
                    ? t('common.loading', '加载中…')
                    : t('page.reports.download', '下载报告')}
                </Button>,
              ]
            : []),
          <Button
            type="button"
            key="generate"
            onClick={() => void generateNow()}
            disabled={generating}
            variant="primary"
            size="sm"
          >
            <Play size={13} />
            {generating
              ? t('page.reports.generating', '正在生成…')
              : t('page.reports.generateNow', '立即生成周报')}
          </Button>,
          <button
            type="button"
            key="refresh"
            onClick={() => void fetchList()}
            className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border border-gray-300 dark:border-white/[0.08] text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-white/[0.04]"
          >
            <RefreshCw size={13} />
            {t('common.refresh', '刷新')}
          </button>,
        ]}
      />

      <div className={cn('flex-1 flex min-h-0', compact ? 'flex-col' : 'px-5 pb-5 gap-4')}>
        {/* 左:产物列表 */}
        {showList && (
          <div
            className={cn(
              'flex flex-col bg-white dark:bg-surface-tertiary min-h-0 min-w-0',
              compact
                ? 'w-full flex-1'
                : 'w-72 flex-shrink-0 rounded-xl border border-gray-200/70 dark:border-white/[0.06]',
            )}
            data-testid={compact ? 'reports-list-pane' : undefined}
          >
            <div className="px-3 py-2 border-b border-gray-200/70 dark:border-white/[0.06] text-[11px] text-gray-400 dark:text-gray-500 font-medium">
              {loading
                ? t('common.loading', '加载中…')
                : // t() 不做插值,占位符按代码库惯例手动替换
                  t('page.reports.count', `共 ${sorted.length} 份`).replace(
                    '{n}',
                    String(sorted.length),
                  )}
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {loading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 骨架屏静态元素
                  <Skeleton key={`s-${i}`} className="h-10 w-full rounded-lg" />
                ))
              ) : sorted.length === 0 ? (
                <EmptyState
                  icon={<FileText size={26} />}
                  title={t('page.reports.empty', '暂无报告产物')}
                  description={t(
                    'page.reports.emptyDesc',
                    '点击右上角"立即生成周报",或等待周五定时任务自动产出。',
                  )}
                />
              ) : (
                sorted.map((e) => (
                  <ReportRow
                    key={e.name}
                    entry={e}
                    selected={e.name === selectedName}
                    onSelect={() => void select(e.name)}
                    touch={compact}
                  />
                ))
              )}
            </div>
            {error && (
              <div className="px-3 py-2 text-xs text-red-600 dark:text-red-400 border-t border-red-200/50 dark:border-red-400/20">
                {error}
              </div>
            )}
          </div>
        )}

        {/* 右:预览 */}
        {showPreview && (
          <div
            className={cn(
              'overflow-y-auto min-w-0 bg-white dark:bg-surface-tertiary',
              compact
                ? 'w-full flex-1 p-4'
                : 'flex-1 rounded-xl border border-gray-200/70 dark:border-white/[0.06] p-5',
            )}
            data-testid={compact ? 'reports-preview-pane' : undefined}
          >
            {contentLoading ? (
              <div className="space-y-3">
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-4/5" />
              </div>
            ) : selectedName && content ? (
              <>
                {!compact && (
                  <div className="text-xs text-gray-400 dark:text-gray-500 mb-3 font-mono break-all">
                    {selectedName}
                  </div>
                )}
                {/* 长报告渐进渲染: fence 安全切分 + 视口附近懒挂载(智能调优 2026-09-02) */}
                <LazyMarkdownReport content={content} />
              </>
            ) : (
              <EmptyState
                icon={<FileText size={28} />}
                title={t('page.reports.previewEmpty', '选择左侧产物查看')}
                description={t(
                  'page.reports.previewEmptyDesc',
                  '报告产物支持 Markdown/JSON/文本,可直接阅读或复制。',
                )}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function ReportRow({
  entry,
  selected,
  onSelect,
  touch = false,
}: {
  entry: ReportEntry
  selected: boolean
  onSelect: () => void
  /** 触屏: 行加高, 手指点得中 */
  touch?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full text-left px-2.5 ${touch ? 'py-3' : 'py-2'} rounded-lg transition-colors ${
        selected
          ? 'bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300'
          : 'hover:bg-gray-50 dark:hover:bg-white/[0.04]'
      }`}
    >
      <div className={`font-medium truncate ${touch ? 'text-sm' : 'text-xs'}`}>{entry.name}</div>
      <div className="text-[10px] text-gray-400 dark:text-gray-500 mt-0.5">
        {formatDateTime(entry.mtimeMs)} · {formatBytes(entry.size)}
      </div>
    </button>
  )
}
