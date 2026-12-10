// =============================================================
// SettingRow — 设置项行布局
// 左侧 label + 描述(可选)+ HintIcon, 右侧 children 控件
// 紧凑布局（窄于 1024px）下改成上下堆叠：说明在上、控件占满一行——
// 「标签在左、控件在右、控件不收缩」在手机上会把标签挤成一个字。
// Toggle / Select / Number 三种行都包着这一个组件，改这里一处即可。
// =============================================================

import type { ReactNode } from 'react'
import { useCompactLayout } from '../../../hooks/useCompactLayout'
import { cn } from '../../../lib/ui-utils'
import { HintIcon } from './HintIcon'

export interface SettingRowProps {
  label: string
  path: string
  description?: string
  children: ReactNode
}

export function SettingRow({ label, path, description, children }: SettingRowProps) {
  const compact = useCompactLayout()
  return (
    <div
      className={
        compact
          ? 'flex flex-col gap-2 px-4 py-3'
          : 'flex items-start justify-between gap-6 px-5 py-4'
      }
    >
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-0.5">
          <span className="text-sm font-medium text-gray-800 dark:text-gray-200">{label}</span>
          <HintIcon path={path} />
        </div>
        {description && (
          <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed mt-0.5">
            {description}
          </p>
        )}
      </div>
      <div
        className={cn(
          'flex items-center',
          compact ? 'setting-row-control min-w-0 flex-wrap gap-2' : 'flex-shrink-0',
        )}
      >
        {children}
      </div>
    </div>
  )
}
