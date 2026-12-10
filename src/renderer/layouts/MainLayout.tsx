// =============================================================
// 主布局 — 侧边栏导航 + 内容区
// M22 瘦身: bootstrap 上移 App.tsx; 快捷键 → useGlobalShortcuts;
//          Agent 状态列表 → AgentStatusBar; 折叠持久化 → useLocalStorage
// 视口窄于 1024px（手机、平板竖屏、窄窗口）时外壳换成顶栏 + 底部标签栏（ADR 0015；断点见 ADR 0025）。
// 两种布局共用同一个根节点和同一个页面出口 <main>：跨过断点（平板转屏、拖窗口）时页面不重挂载。
// =============================================================

import { PanelLeft, PanelLeftClose, Search } from 'lucide-react'
import { lazy, Suspense, useCallback } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { AppLogo } from '../components/AppLogo'
import { usePaletteHotkey } from '../components/command-palette/use-palette-hotkey'
import { ConnectionCenter } from '../components/connection-center/ConnectionCenter'
import { RemoteAccessCenter } from '../components/connection-center/RemoteAccessCenter'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { HostConnectionBanner } from '../components/HostConnectionBanner'
import { NotificationCenter } from '../components/notification/NotificationCenter'
import { useNotificationListener } from '../components/notification/useNotificationListener'
import { OnboardingWizard } from '../components/onboarding/OnboardingWizard'
import { ThemeToggle } from '../components/ThemeToggle'
import { isNavItemEnabled, NAV_ITEMS } from '../config/nav-items'
import { useCompactLayout } from '../hooks/useCompactLayout'
import { useGlobalShortcuts } from '../hooks/useGlobalShortcuts'
import { useLocalStorage } from '../hooks/useLocalStorage'
import { useT } from '../i18n'
import { cn } from '../lib/ui-utils'
import { useAgentStore } from '../stores/agent/store'
import { useChatStore } from '../stores/chat/store'
import { useLabSwitchStore } from '../stores/labSwitchStore'
import { usePaletteStore } from '../stores/paletteStore'

// 命令面板本体懒加载(560 行 + 搜索索引在 entry 之外);热键 shim 常驻本组件
const LazyCommandPalette = lazy(() =>
  import('../components/command-palette/CommandPalette').then((m) => ({
    default: m.CommandPalette,
  })),
)

import { AgentStatusBar } from './AgentStatusBar'
import { CompactDock, CompactTopBar } from './CompactShell'

/** localStorage key for sidebar collapsed state */
const SIDEBAR_COLLAPSED_KEY = 'ea.sidebar.collapsed'

// 旧版以 '1'/'0' 明文存储,一次性迁移为 useLocalStorage 的 JSON 布尔格式
;(function migrateLegacyCollapsed() {
  try {
    const raw = localStorage.getItem(SIDEBAR_COLLAPSED_KEY)
    if (raw === '1' || raw === '0') {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, JSON.stringify(raw === '1'))
    }
  } catch {
    /* localStorage 不可用时静默降级 */
  }
})()

export function MainLayout() {
  const { t } = useT()
  const location = useLocation()
  const agents = useAgentStore((s) => s.agents)
  const chatStreaming = useChatStore((s) => s.isStreaming)
  // 实验室管理总开关:关闭时那一项不渲染;map 仍按原始数组走,快捷键编号不变
  const labEnabled = useLabSwitchStore((s) => s.labEnabled)
  // 紧凑布局(视口窄于 1024px):外壳换成顶栏 + 底部标签栏,不渲染侧边栏。
  // 桌面窗口最窄 1024px 走不到这里,桌面渲染出来的结构与类名逐字节不变(ADR 0015)。
  const compact = useCompactLayout()

  // 可折叠侧边栏: 状态持久化到 localStorage, 折叠后只显示图标列
  // (历史值可能为明文 '1'/'0' 解析出的 1/0,Boolean 归一保证语义)
  const [storedCollapsed, setCollapsed] = useLocalStorage<boolean>(SIDEBAR_COLLAPSED_KEY, false)
  const collapsed = Boolean(storedCollapsed)
  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => !prev)
  }, [setCollapsed])

  // 桌面级全局快捷键 (Ctrl+1..9 / Ctrl+, / Ctrl+B)
  useGlobalShortcuts({ onToggleSidebar: toggleCollapsed })

  // 全局搜索命令面板 (Ctrl+K) — 侧边栏按钮入口 + 热键 shim(面板本体懒挂载,
  // 未挂载时其内部监听不存在,热键必须常驻此处;面板内部监听已随之移除避免双 toggle)
  const paletteOpen = usePaletteStore((s) => s.open)
  usePaletteHotkey()
  const togglePalette = useCallback(() => {
    usePaletteStore.getState().toggle()
  }, [])

  // 通知中心事件监听 — Agent 运行结果/定时任务状态 → 通知面板(全局挂载一次)
  useNotificationListener()

  const runningCount = agents.filter((a) => a.status === 'running').length
  const errorCount = agents.filter((a) => a.status === 'error').length
  // Logo 状态点反映全局 agent 状态: 有错误→红, 有运行→蓝脉冲, 否则→绿
  const logoStatus = errorCount > 0 ? 'error' : runningCount > 0 ? 'running' : 'idle'

  // 页面出口。紧凑布局下它同时就是外壳的内容区(探针量内容区认 compact-content):
  // 它是外壳根的 flex 子项,高度才是确定的,页面的 h-full 才接得上外壳。
  // 两种布局下它是同一个元素、在根下的同一个位置 —— 所以跨过断点时页面不重挂载。
  const pageOutlet = (
    <main
      className="flex-1 min-h-0 overflow-hidden"
      data-testid={compact ? 'compact-content' : undefined}
    >
      <ErrorBoundary resetKey={location.pathname}>
        <div className="h-full min-h-0 page-enter">
          <Outlet />
        </div>
      </ErrorBoundary>
    </main>
  )
  const globalOverlays = (
    <>
      {/* ── 全局搜索命令面板 (Ctrl+K,首次唤起时按需加载) ── */}
      {paletteOpen && (
        <Suspense fallback={null}>
          <LazyCommandPalette />
        </Suspense>
      )}

      {/* ── 浏览器 WebUI / 远程访问: 与电脑断开时的提示 (Electron 里不显示) ── */}
      <HostConnectionBanner />

      {/* ── 首次使用引导向导(检测: 无班级且未完成引导) ── */}
      <OnboardingWizard />
    </>
  )

  // 外壳的根:桌面是「侧边栏 | 内容」的横向排布;紧凑布局是占满可视视口的纵向排布
  // (软键盘弹出时按 --ea-vv-* 收缩)。根下依次是: 顶部栏或侧边栏、页面出口、底部标签栏(仅紧凑)、全局覆盖层。
  // 紧凑布局多出来的那几块都是条件渲染, 页面出口 <main> 始终在第二个位置上。
  return (
    <div
      data-testid={compact ? 'compact-shell' : undefined}
      className={
        compact
          ? 'fixed inset-x-0 top-[var(--ea-vv-top,0px)] flex h-[var(--ea-vv-height,100dvh)] flex-col bg-canvas text-gray-900 dark:text-gray-100'
          : 'flex h-screen bg-canvas text-gray-900 dark:text-gray-100'
      }
    >
      {compact ? (
        <CompactTopBar logoStatus={logoStatus} onOpenPalette={togglePalette} />
      ) : (
        /* ── 侧边栏 ── */
        <aside
          className={cn(
            'flex-shrink-0 border-r border-gray-200/60 dark:border-white/[0.06] flex flex-col bg-white/80 dark:bg-surface-secondary/90 backdrop-blur-xl transition-all duration-200 ease-out',
            collapsed ? 'w-[68px]' : 'w-60',
          )}
        >
          {/* Logo + 折叠按钮 */}
          <div
            className={cn(
              'flex items-center border-b border-gray-200/60 dark:border-white/[0.06] relative',
              collapsed ? 'flex-col justify-center gap-2 h-[76px] py-2' : 'h-16 px-5 gap-3',
            )}
          >
            {/* 统一品牌标识: 与系统图标(任务栏/托盘)完全一致的真实 SVG */}
            <div className="transition-transform duration-200 hover:scale-105 drop-shadow-md shadow-blue-500/20 flex-shrink-0">
              <AppLogo size={32} status={logoStatus} />
            </div>
            {!collapsed && (
              <div className="flex flex-col min-w-0 flex-1">
                <span className="text-sm font-bold tracking-tight text-gray-900 dark:text-white leading-tight truncate">
                  {t('app.name', 'Education Advisor')}
                </span>
                <span className="text-[10px] text-gray-400 dark:text-gray-500 font-medium tracking-wide truncate">
                  {t('app.tagline', '智能教育管理助手')}
                </span>
              </div>
            )}
            {/* 折叠/展开按钮 — 展开态浮在右侧; 折叠态在 Logo 下方居中 */}
            <button
              type="button"
              onClick={toggleCollapsed}
              aria-label={
                collapsed ? t('sidebar.expand', '展开侧边栏') : t('sidebar.collapse', '折叠侧边栏')
              }
              title={`${t('sidebar.toggle', '折叠/展开')} (Ctrl+B)`}
              className={cn(
                'inline-flex items-center justify-center w-6 h-6 rounded-md text-gray-400 dark:text-gray-500 flex-shrink-0',
                'hover:bg-gray-100 dark:hover:bg-white/[0.08] hover:text-gray-700 dark:hover:text-gray-300',
                'focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50 transition-colors',
                collapsed ? '' : 'absolute right-2 top-1/2 -translate-y-1/2',
              )}
            >
              {collapsed ? (
                <PanelLeft className="h-4 w-4" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
            </button>
          </div>

          {/* 导航 */}
          <nav
            className={cn('flex-1 py-3 overflow-y-auto space-y-0.5', collapsed ? 'px-2' : 'px-3')}
          >
            {/* 全局搜索入口 — 点击或 Ctrl+K 打开命令面板 */}
            <button
              type="button"
              onClick={togglePalette}
              aria-label={t('palette.trigger', '全局搜索')}
              title={`${t('palette.trigger', '全局搜索')} (Ctrl+K)`}
              className={cn(
                'mb-2 flex items-center text-[13px] font-medium rounded-lg border border-gray-200/80 dark:border-white/[0.08]',
                'bg-gray-50/80 dark:bg-white/[0.03] text-gray-400 dark:text-gray-500',
                'hover:bg-gray-100 dark:hover:bg-white/[0.07] hover:text-gray-600 dark:hover:text-gray-300',
                'focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 transition-colors',
                collapsed ? 'justify-center px-0 py-2.5' : 'gap-2.5 px-3 py-2',
              )}
            >
              <Search size={16} className="flex-shrink-0" />
              {!collapsed && (
                <>
                  <span className="truncate flex-1 text-left">
                    {t('palette.triggerLabel', '搜索…')}
                  </span>
                  <kbd className="ml-auto font-mono text-[10px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-white/[0.06]">
                    Ctrl K
                  </kbd>
                </>
              )}
            </button>
            {NAV_ITEMS.map((item, idx) => {
              if (!isNavItemEnabled(item, labEnabled)) return null
              const Icon = item.icon
              const shortcut = idx < 9 ? idx + 1 : null
              const label = t(item.labelKey)
              const chatRunning = item.path === '/chat' && chatStreaming
              const runningHint = t('nav.chat.running', '回复中')
              return (
                <NavLink
                  key={item.path}
                  to={item.path}
                  title={
                    collapsed
                      ? `${label}${chatRunning ? ` · ${runningHint}` : ''}${shortcut ? ` (Ctrl+${shortcut})` : ''}`
                      : undefined
                  }
                  className={({ isActive }) =>
                    cn(
                      'group relative flex items-center text-[13px] font-medium rounded-lg transition-all duration-200',
                      'focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
                      collapsed ? 'justify-center px-0 py-2.5' : 'gap-3 px-3 py-2',
                      isActive
                        ? 'bg-gradient-to-r from-blue-500/[0.12] to-indigo-500/[0.06] text-blue-700 dark:text-blue-400 shadow-[inset_0_0_0_1px_rgba(59,130,246,0.15)] dark:shadow-[inset_0_0_0_1px_rgba(96,165,250,0.18)]'
                        : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-white/[0.05] hover:text-gray-800 dark:hover:text-gray-200',
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      {/* 左侧高亮指示条 — 激活时显示(品牌渐变) */}
                      <span
                        className={cn(
                          'absolute left-0 top-1/2 -translate-y-1/2 h-5 w-[3px] rounded-r-full bg-gradient-to-b from-blue-500 to-indigo-500 dark:from-blue-400 dark:to-indigo-400 transition-all duration-200',
                          isActive ? 'opacity-100 scale-y-100' : 'opacity-0 scale-y-0',
                        )}
                        aria-hidden="true"
                      />
                      <Icon
                        size={19}
                        strokeWidth={isActive ? 2.4 : 2.0}
                        className="flex-shrink-0 transition-all duration-200"
                      />
                      {chatRunning && collapsed && (
                        <span
                          className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-blue-500 dark:bg-blue-400 animate-pulse"
                          role="status"
                          aria-label={runningHint}
                        />
                      )}
                      {!collapsed && <span className="truncate flex-1">{label}</span>}
                      {chatRunning && !collapsed && (
                        <span
                          className="w-1.5 h-1.5 rounded-full bg-blue-500 dark:bg-blue-400 animate-pulse flex-shrink-0"
                          title={runningHint}
                          role="status"
                          aria-label={runningHint}
                        />
                      )}
                      {/* 快捷键提示徽章 — 前 9 项显示数字, hover 时高亮(仅展开态) */}
                      {shortcut && !collapsed && (
                        <kbd className="ml-auto hidden md:inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded font-mono text-[10px] text-gray-400 dark:text-gray-500 bg-gray-100 dark:bg-white/[0.06] opacity-0 group-hover:opacity-100 transition-opacity duration-150">
                          {shortcut}
                        </kbd>
                      )}
                    </>
                  )}
                </NavLink>
              )
            })}
          </nav>

          {/* Agent 状态 — 折叠态只显示状态点列 */}
          <AgentStatusBar agents={agents} collapsed={collapsed} />

          {/* 底部工具区: 远程控制(手机图标) + 连接中心 + 通知中心 + 主题切换 (折叠态纵向堆叠,展开态横向排列) */}
          <div
            className={cn(
              'border-t border-gray-200/60 dark:border-white/[0.06]',
              collapsed ? 'p-2 flex flex-col items-center gap-1' : 'p-3 flex items-center gap-2',
            )}
          >
            <RemoteAccessCenter showPanelRequests />
            <ConnectionCenter />
            <NotificationCenter />
            {!collapsed && (
              <div className="flex-1 min-w-0">
                <ThemeToggle />
              </div>
            )}
            {collapsed && <ThemeToggle iconOnly />}
          </div>
        </aside>
      )}

      {/* ── 内容区 (两种布局共用同一个元素) ── */}
      {pageOutlet}

      {/* ── 底部标签栏与「更多」清单 (仅紧凑布局) ── */}
      {compact && (
        <CompactDock agents={agents} chatStreaming={chatStreaming} onOpenPalette={togglePalette} />
      )}

      {/* ── 全局搜索命令面板、断开连接提示、首次使用引导向导 ── */}
      {globalOverlays}
    </div>
  )
}
