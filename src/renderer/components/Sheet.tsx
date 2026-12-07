// =============================================================
// Sheet — 紧凑布局下的全屏抽屉（会话列表、选学生、更多页面…）
// 只在紧凑布局里用：桌面仍是左右分栏，不走这里（ADR 0015）。
// 里面包的往往就是原来那个侧栏组件，不为手机复制一份业务逻辑。
//
// 就地渲染、不挂到 body：fixed 元素以最近的带 transform 的祖先为包含块——
// 页面外面那层 page-enter 入场动画就是，所以从页面里打开的抽屉铺满「顶栏与
// 标签栏之间的内容区」，并和页面里的确认框（z-50 / z-60）在同一个层叠上下文里，
// 抽屉的 z 更低，确认框自然盖在它上面。从外壳里打开的「更多」没有这层祖先，铺满整屏。
// =============================================================

import { type ReactNode, useEffect, useRef } from 'react'
import { cn } from '../lib/ui-utils'
import { BackButton } from './BackButton'

interface SheetProps {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  /** 抽屉自己滚动（默认）。内容是自带滚动的列表时关掉，让孩子撑满。 */
  scroll?: boolean
  testId?: string
}

export function Sheet({ open, title, onClose, children, scroll = true, testId }: SheetProps) {
  const closeRef = useRef<HTMLButtonElement>(null)
  // onClose 经 ref 读最新的一份：只订阅一次，不在每次父组件重渲染时重挂
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCloseRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      // 关闭后把焦点还回去；原来的元素已经不在了就算了
      if (previous?.isConnected) previous.focus()
    }
  }, [open])

  if (!open) return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid={testId}
      className="fixed inset-0 z-[45] flex flex-col bg-white text-gray-900 dark:bg-surface-primary dark:text-gray-100"
    >
      <header className="flex h-12 flex-shrink-0 items-center gap-1 border-b border-gray-200/80 px-2 dark:border-white/[0.06]">
        <BackButton ref={closeRef} onClick={onClose} testId="sheet-back" />
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{title}</h2>
      </header>
      {/* overscroll-contain: 抽屉是页面根节点的后代, 不拦的话抽屉里的列表滚到头会接着滚它背后那一页 */}
      <div
        className={cn(
          'min-h-0 flex-1 overscroll-contain',
          scroll ? 'overflow-y-auto px-4 pb-6 pt-3' : 'flex flex-col overflow-hidden',
        )}
      >
        {children}
      </div>
    </div>
  )
}
