// =============================================================
// PageHeader — 统一页面头部组件
// 解决 13 个页面头部字号/padding 不一致的问题。
// 紧凑布局（窄于 1024px）下操作区换到标题下方并自行折行，不再把标题挤没。
// =============================================================

import type { ReactNode } from 'react'
import { useCompactLayout } from '../hooks/useCompactLayout'
import { cn } from '../lib/ui-utils'
import { BackButton } from './BackButton'

interface PageHeaderProps {
  /** 主标题 */
  title: string
  /** 副标题 */
  subtitle?: string
  /** 右侧操作区 */
  actions?: ReactNode
  /** 返回（紧凑布局下详情占满整屏, 靠它回到列表） */
  onBack?: () => void
  /** 标题字号 */
  size?: 'sm' | 'md' | 'lg'
  /** 是否粘性吸顶 */
  sticky?: boolean
  /** 额外样式 */
  className?: string
}

const titleSizeMap = {
  sm: 'text-base font-semibold',
  md: 'text-xl font-semibold',
  lg: 'text-2xl font-bold',
}

export function PageHeader({
  title,
  subtitle,
  actions,
  onBack,
  size = 'md',
  sticky = false,
  className,
}: PageHeaderProps) {
  const compact = useCompactLayout()
  const titleBlock = (
    <div className="min-w-0">
      <h1
        className={cn('tracking-tight text-gray-900 dark:text-white truncate', titleSizeMap[size])}
        title={title}
      >
        {title}
      </h1>
      {subtitle && (
        <p className="text-xs text-gray-400 dark:text-gray-500 mt-1 truncate" title={subtitle}>
          {subtitle}
        </p>
      )}
    </div>
  )
  return (
    <div
      className={cn(
        compact
          ? 'flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 flex-shrink-0 border-b border-gray-200/80 dark:border-white/[0.06]'
          : 'flex items-center justify-between px-6 py-4 flex-shrink-0 border-b border-gray-200/80 dark:border-white/[0.06]',
        sticky &&
          'sticky top-0 z-10 bg-white/85 dark:bg-surface-tertiary/85 backdrop-blur-md shadow-[0_1px_0_rgba(15,23,42,0.04)] dark:shadow-none',
        className,
      )}
    >
      {onBack ? (
        <div className="flex min-w-0 items-center gap-1">
          <BackButton onClick={onBack} testId="page-back" />
          {titleBlock}
        </div>
      ) : (
        titleBlock
      )}
      {actions && (
        <div
          className={
            compact
              ? 'flex basis-full min-w-0 flex-wrap items-center gap-2'
              : 'flex items-center gap-2 flex-shrink-0 ml-4'
          }
        >
          {actions}
        </div>
      )}
    </div>
  )
}
