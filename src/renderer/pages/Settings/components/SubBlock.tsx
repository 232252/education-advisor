// =============================================================
// SubBlock — Section 内部的分组小标题
// 一张设置卡分几块时用(本机 WebUI 卡 = 局域网访问 + 远程访问)。
// 自带锚点 id:配合 Section 的 anchorIds,深链能直接落到这一块。
// =============================================================

import type { ReactNode } from 'react'

export interface SubBlockProps {
  /** 锚点 id:与 Section 的 anchorIds 对应,hash 命中时滚动到这里 */
  id?: string
  title: string
  description?: string
  children: ReactNode
}

export function SubBlock({ id, title, description, children }: SubBlockProps) {
  return (
    <div id={id} className="scroll-mt-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-5 pt-4 pb-1">
        <h3 className="text-xs font-semibold tracking-wide text-gray-500 dark:text-gray-400">
          {title}
        </h3>
        {description && (
          <span className="text-[11px] text-gray-400 dark:text-gray-500">{description}</span>
        )}
      </div>
      <div className="divide-y divide-gray-200 dark:divide-gray-700/60">{children}</div>
    </div>
  )
}
