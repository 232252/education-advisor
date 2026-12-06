// =============================================================
// CompactShell — 紧凑布局的外壳（视口窄于 768px）：顶栏 + 内容 + 底部标签栏
// 桌面不走这里（窗口最小宽度 1024）；侧边栏那套在 MainLayout 的桌面分支里。
// 底部四个常用入口，其余页面收在「更多」的全屏清单里。见 ADR 0015。
// =============================================================

import type { AgentListItem } from '@shared/types'
import { MoreHorizontal, Search } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { AppLogo } from '../components/AppLogo'
import { ConnectionCenter } from '../components/connection-center/ConnectionCenter'
import { NotificationCenter } from '../components/notification/NotificationCenter'
import { Sheet } from '../components/Sheet'
import { ThemeToggle } from '../components/ThemeToggle'
import { isNavItemEnabled, NAV_ITEMS } from '../config/nav-items'
import { useVisualViewport } from '../hooks/useVisualViewport'
import { useT } from '../i18n'
import { cn } from '../lib/ui-utils'
import { useLabSwitchStore } from '../stores/labSwitchStore'
import { AgentStatusBar } from './AgentStatusBar'

/** 底部标签栏的四个常用入口；其余页面在「更多」里。数组顺序即显示顺序。 */
const COMPACT_TAB_PATHS = ['/dashboard', '/chat', '/students', '/academics']

interface CompactShellProps {
  children: ReactNode
  logoStatus: 'error' | 'running' | 'idle'
  agents: AgentListItem[]
  /** 对话正在回复：对话标签上加一个跳动的点（与桌面侧栏同一语义） */
  chatStreaming: boolean
  onOpenPalette: () => void
}

/** 「更多」清单里的一行：至少 48px 高，整行可点。 */
function MoreRow({
  to,
  label,
  icon: Icon,
  onNavigate,
}: {
  to: string
  label: string
  icon: (typeof NAV_ITEMS)[number]['icon']
  onNavigate: () => void
}) {
  return (
    <NavLink
      to={to}
      onClick={onNavigate}
      className="flex min-h-12 items-center gap-3 rounded-lg px-3 text-[15px] font-medium text-gray-700 active:bg-gray-100 dark:text-gray-200 dark:active:bg-white/[0.06]"
    >
      <Icon size={20} className="flex-shrink-0" />
      <span className="truncate">{label}</span>
    </NavLink>
  )
}

export function CompactShell({
  children,
  logoStatus,
  agents,
  chatStreaming,
  onOpenPalette,
}: CompactShellProps) {
  const { t } = useT()
  const location = useLocation()
  const labEnabled = useLabSwitchStore((s) => s.labEnabled)
  const [moreOpen, setMoreOpen] = useState(false)

  // 软键盘弹出时按可视视口收缩，贴底的输入框不被盖住
  useVisualViewport()

  // 换了页面就收起「更多」：从清单里点进去，或浏览器的前进后退
  // biome-ignore lint/correctness/useExhaustiveDependencies: 触发器式 effect，路径一变就收起
  useEffect(() => {
    setMoreOpen(false)
  }, [location.pathname])

  const title = NAV_ITEMS.find((item) => item.path === location.pathname)
  const tabs = NAV_ITEMS.filter((item) => COMPACT_TAB_PATHS.includes(item.path))
  const moreItems = NAV_ITEMS.filter(
    (item) => !COMPACT_TAB_PATHS.includes(item.path) && isNavItemEnabled(item, labEnabled),
  )
  const closeMore = (): void => setMoreOpen(false)

  return (
    <div
      data-testid="compact-shell"
      className="fixed inset-x-0 top-[var(--ea-vv-top,0px)] flex h-[var(--ea-vv-height,100dvh)] flex-col bg-canvas text-gray-900 dark:text-gray-100"
    >
      {/* ── 顶栏 ── */}
      <header
        data-testid="compact-topbar"
        className="compact-topbar flex h-12 flex-shrink-0 items-center gap-1 border-b border-gray-200/80 bg-white/80 px-2 dark:border-white/[0.06] dark:bg-surface-secondary/90"
      >
        <div className="flex-shrink-0 py-[env(safe-area-inset-top)]">
          <AppLogo size={24} status={logoStatus} />
        </div>
        <h1 className="min-w-0 flex-1 truncate px-1 text-base font-semibold">
          {title ? t(title.labelKey) : ''}
        </h1>
        <button
          type="button"
          onClick={onOpenPalette}
          aria-label={t('palette.trigger', '全局搜索')}
          className="inline-flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-white/[0.08]"
        >
          <Search size={20} />
        </button>
        <ConnectionCenter />
        <NotificationCenter />
      </header>

      {/* ── 内容区 ──
        纵向 flex：页面出口那层 <main> 是 flex 子项才有确定高度，页面的 h-full 才接得上外壳的高度；
        做成普通块级容器的话，页面根节点的高度会退化成「内容有多高就多高」——贴底的输入框悬空、
        长页面被这里裁掉又滚不动。页面出口自带 <main>，这里不能再套一个。 */}
      <div data-testid="compact-content" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
      </div>

      {/* ── 底部标签栏 ── */}
      <nav
        aria-label={t('nav.tabbarAria', '页面导航')}
        data-testid="compact-tabbar"
        className="flex flex-shrink-0 border-t border-gray-200/60 bg-white/90 pb-[env(safe-area-inset-bottom)] dark:border-white/[0.06] dark:bg-surface-secondary/90"
      >
        {tabs.map((item) => {
          const Icon = item.icon
          return (
            <NavLink
              key={item.path}
              to={item.path}
              className={({ isActive }) =>
                cn(
                  'flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium',
                  isActive
                    ? 'text-blue-700 dark:text-blue-400'
                    : 'text-gray-500 dark:text-gray-400',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span className="relative">
                    <Icon size={22} strokeWidth={isActive ? 2.4 : 2} />
                    {item.path === '/chat' && chatStreaming && (
                      <span
                        className="absolute -right-1.5 -top-1 h-2 w-2 rounded-full bg-blue-500 animate-pulse dark:bg-blue-400"
                        role="status"
                        aria-label={t('nav.chat.running', '回复中')}
                      />
                    )}
                  </span>
                  <span className="truncate">{t(item.labelKey)}</span>
                </>
              )}
            </NavLink>
          )
        })}
        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          aria-label={t('nav.more', '更多')}
          aria-expanded={moreOpen}
          data-testid="compact-more"
          className={cn(
            'flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium',
            moreOpen ? 'text-blue-700 dark:text-blue-400' : 'text-gray-500 dark:text-gray-400',
          )}
        >
          <MoreHorizontal size={22} />
          <span>{t('nav.more', '更多')}</span>
        </button>
      </nav>

      {/* ── 更多：其余页面、Agent 状态、主题切换 ── */}
      <Sheet
        open={moreOpen}
        title={t('nav.moreTitle', '更多页面')}
        onClose={closeMore}
        testId="compact-more-sheet"
      >
        <button
          type="button"
          onClick={() => {
            closeMore()
            onOpenPalette()
          }}
          className="flex min-h-12 w-full items-center gap-3 rounded-lg border border-gray-200/80 bg-gray-50/80 px-3 text-[15px] font-medium text-gray-400 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-gray-500"
        >
          <Search size={20} />
          <span>{t('palette.triggerLabel', '搜索…')}</span>
        </button>
        <div className="mt-2 space-y-0.5" data-testid="compact-more-pages">
          {moreItems.map((item) => (
            <MoreRow
              key={item.path}
              to={item.path}
              label={t(item.labelKey)}
              icon={item.icon}
              onNavigate={closeMore}
            />
          ))}
        </div>
        <div className="mt-4 space-y-3">
          <div className="rounded-xl border border-gray-200/70 px-3 dark:border-white/[0.06]">
            <AgentStatusBar agents={agents} collapsed={false} />
          </div>
          <div className="rounded-xl border border-gray-200/70 p-1 dark:border-white/[0.06]">
            <ThemeToggle />
          </div>
        </div>
      </Sheet>
    </div>
  )
}
