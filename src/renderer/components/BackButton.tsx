// =============================================================
// BackButton — 紧凑布局下「详情占满整屏」时回到列表的返回按钮
// 触控目标 40×40 (低于 44 的推荐值, 但顶栏高度只有 48, 留 4 像素呼吸)。
// 只在紧凑布局里出现; 桌面仍是左右分栏, 详情不需要返回。
// =============================================================

import { ArrowLeft } from 'lucide-react'
import type { Ref } from 'react'
import { useT } from '../i18n'
import { cn } from '../lib/ui-utils'

interface BackButtonProps {
  onClick: () => void
  /** 无障碍名称, 默认「返回」 */
  label?: string
  className?: string
  testId?: string
  /** 抽屉打开时要把焦点放在返回键上, 由调用方传入 */
  ref?: Ref<HTMLButtonElement>
}

export function BackButton({
  onClick,
  label,
  className,
  testId = 'back-button',
  ref,
}: BackButtonProps) {
  const { t } = useT()
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      aria-label={label ?? t('common.back', '返回')}
      data-testid={testId}
      className={cn(
        'inline-flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-white/[0.08]',
        className,
      )}
    >
      <ArrowLeft size={20} />
    </button>
  )
}
