// =============================================================
// LoadFailedBanner — 「N 项数据加载失败」条的共用件
//
// useMultiLoader 把失败的 key 记在 errors 里,由页面决定怎么呈现。DashboardPage 原来有一条
// 内联的失败条,学业页与班级成绩分析没有 —— 同一件事各写各的容易漏(batch255)。
// errors 为空时什么都不画。
// 列出来的名字走 loadSourceLabel(batch260):key 是 fetcher 的标识符,教师看不懂。
// =============================================================

import { AlertTriangle, RotateCw } from 'lucide-react'
import { t, tr } from '../i18n'
import { loadSourceLabel } from '../lib/load-source-labels'
import { Button } from './Button'

export function LoadFailedBanner({
  errors,
  onRetry,
}: {
  errors: Record<string, Error | undefined>
  onRetry: () => void
}) {
  const failed = Object.keys(errors).filter((key) => errors[key])
  if (failed.length === 0) return null
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300/60 dark:border-amber-500/30 bg-amber-50/80 dark:bg-amber-500/10 px-4 py-2.5"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        <span>
          {tr('common.partialLoadFailed', { n: failed.length }, '{n} 项数据加载失败')}:
          <span className="ml-1 opacity-75">{failed.map(loadSourceLabel).join('、')}</span>
        </span>
      </div>
      <Button
        variant="outline"
        size="sm"
        icon={<RotateCw className="h-3.5 w-3.5" />}
        onClick={onRetry}
        className="shrink-0 whitespace-nowrap"
      >
        {t('common.retry', '重试')}
      </Button>
    </div>
  )
}
