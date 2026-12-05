// =============================================================
// 根组件 — 路由 + 布局（路由级代码分割版）
// =============================================================

import { lazy, Suspense, useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AgentQuestionHost } from './components/AgentQuestionHost'
import { ContextMenu } from './components/ContextMenu'
import { ErrorBoundary } from './components/ErrorBoundary'
import { TeacherConfirmHost } from './components/TeacherConfirmHost'
import { ToastContainer } from './components/ToastContainer'
import { useChatAgentBridge } from './hooks/useChatAgentBridge'
import { useForwardConsole } from './hooks/useForwardConsole'
import { useTheme } from './hooks/useTheme'
import { MainLayout } from './layouts/MainLayout'
import { setShowChatImages } from './lib/chat-image-pref'
import { getAPI } from './lib/ipc-client'
import { useAgentStore } from './stores/agent/store'
import { useLabSwitchStore } from './stores/labSwitchStore'

// 路由级懒加载 — 首屏仅加载 MainLayout + DashboardPage
const DashboardPage = lazy(() =>
  import('./pages/Dashboard/DashboardPage').then((m) => ({ default: m.DashboardPage })),
)
const ChatPage = lazy(() => import('./pages/Chat/ChatPage').then((m) => ({ default: m.ChatPage })))
const StudentsPage = lazy(() =>
  import('./pages/Students/StudentsPage').then((m) => ({ default: m.StudentsPage })),
)
const ClassesPage = lazy(() =>
  import('./pages/Classes/ClassesPage').then((m) => ({ default: m.ClassesPage })),
)
const AcademicsPage = lazy(() =>
  import('./pages/Academics/AcademicsPage').then((m) => ({ default: m.AcademicsPage })),
)
const GradingPage = lazy(() =>
  import('./pages/Grading/GradingPage').then((m) => ({ default: m.GradingPage })),
)
const LabPage = lazy(() => import('./pages/Lab/LabPage').then((m) => ({ default: m.LabPage })))
const AgentsPage = lazy(() =>
  import('./pages/Agents/AgentsPage').then((m) => ({ default: m.AgentsPage })),
)
const ModelsPage = lazy(() =>
  import('./pages/Models/ModelsPage').then((m) => ({ default: m.ModelsPage })),
)
const SkillsPage = lazy(() =>
  import('./pages/Skills/SkillsPage').then((m) => ({ default: m.SkillsPage })),
)
const SchedulerPage = lazy(() =>
  import('./pages/Scheduler/SchedulerPage').then((m) => ({ default: m.SchedulerPage })),
)
const PrivacyPage = lazy(() =>
  import('./pages/Privacy/PrivacyPage').then((m) => ({ default: m.PrivacyPage })),
)
const SettingsPage = lazy(() =>
  import('./pages/Settings/SettingsPage').then((m) => ({ default: m.SettingsPage })),
)
const ReportsPage = lazy(() =>
  import('./pages/Reports/ReportsPage').then((m) => ({ default: m.ReportsPage })),
)
const WelcomePage = lazy(() =>
  import('./pages/Welcome/WelcomePage').then((m) => ({ default: m.WelcomePage })),
)

/** 路由懒加载时的骨架屏 */
function RouteFallback() {
  return (
    <div className="flex items-center justify-center h-full animate-fade-in">
      <div className="space-y-3 p-6 w-full max-w-2xl">
        <div className="animate-pulse rounded-md bg-gray-200 dark:bg-white/[0.06] h-4 w-1/3" />
        <div className="animate-pulse rounded-md bg-gray-200 dark:bg-white/[0.06] h-8 w-1/2" />
        <div className="animate-pulse rounded-md bg-gray-200 dark:bg-white/[0.06] h-3 w-2/3" />
        <div className="grid grid-cols-2 gap-4 mt-6">
          <div className="animate-pulse rounded-xl border border-gray-200/70 dark:border-white/[0.06] bg-white dark:bg-surface-tertiary p-5 space-y-3">
            <div className="animate-pulse rounded-md bg-gray-200 dark:bg-white/[0.06] h-4 w-1/3" />
            <div className="animate-pulse rounded-md bg-gray-200 dark:bg-white/[0.06] h-8 w-1/2" />
          </div>
          <div className="animate-pulse rounded-xl border border-gray-200/70 dark:border-white/[0.06] bg-white dark:bg-surface-tertiary p-5 space-y-3">
            <div className="animate-pulse rounded-md bg-gray-200 dark:bg-white/[0.06] h-4 w-1/3" />
            <div className="animate-pulse rounded-md bg-gray-200 dark:bg-white/[0.06] h-8 w-1/2" />
          </div>
        </div>
      </div>
    </div>
  )
}

/** 实验室管理在设置里关闭时不进页面:入口已隐藏,直接访问 /lab 回到仪表盘 */
function LabRoute() {
  const labEnabled = useLabSwitchStore((s) => s.labEnabled)
  if (!labEnabled) return <Navigate to="/dashboard" replace />
  return <LabPage />
}

export function App() {
  // 初始化主题（dark/light/system）
  useTheme()
  // T2: 装 console 劫持 hook,所有 console 输出转发到 logs/renderer-*.log
  useForwardConsole()

  // M22: App 级 bootstrap — Agent 列表与状态总线只初始化一次
  // (原 MainLayout 内联逻辑上移;MainLayout/ChatPage/useAgentsData 不再各自 fetch)
  const fetchAgents = useAgentStore((s) => s.fetchAgents)
  const initStatusListener = useAgentStore((s) => s.initStatusListener)
  useEffect(() => {
    fetchAgents()
    initStatusListener()
  }, [fetchAgents, initStatusListener])
  useEffect(() => {
    const refreshAfterReconnect = () => {
      fetchAgents()
      void getAPI()
        .settings.get()
        .catch(() => undefined)
      // 主机重连后设置可能已变:实验室总开关跟着刷新
      void useLabSwitchStore.getState().loadLabSwitch()
    }
    window.addEventListener('ea:host-reconnected', refreshAfterReconnect)
    window.addEventListener('ea:host-snapshot', refreshAfterReconnect)
    return () => {
      window.removeEventListener('ea:host-reconnected', refreshAfterReconnect)
      window.removeEventListener('ea:host-snapshot', refreshAfterReconnect)
    }
  }, [fetchAgents])
  useEffect(() => {
    void (async () => {
      try {
        const settings = await getAPI().settings.get()
        const value = settings?.chat?.showImages
        if (typeof value === 'boolean') setShowChatImages(value)
      } catch {
        // 读不到设置时保持默认：显示图片
      }
    })()
    // 实验室管理总开关:侧栏、快捷键、命令面板、插件页与 /lab 路由共用
    void useLabSwitchStore.getState().loadLabSwitch()
  }, [])
  // 对话流桥必须常驻:离开 /chat 时 ChatPage 会卸载,订阅不能跟页面走
  useChatAgentBridge()

  return (
    <ErrorBoundary>
      <HashRouter>
        {/* P2-8: 全局 toast 通知容器,挂载在 Router 之外,跨页面保持 */}
        <ToastContainer />
        <TeacherConfirmHost />
        <AgentQuestionHost />
        {/* 桌面级自定义右键菜单,替代浏览器默认右键 */}
        <ContextMenu />
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            {/* 根路径直接进入系统，/welcome 保留给想看介绍视频的用户 */}
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/welcome" element={<WelcomePage />} />
            <Route element={<MainLayout />}>
              <Route path="/chat" element={<ChatPage />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/students" element={<StudentsPage />} />
              <Route path="/classes" element={<ClassesPage />} />
              <Route path="/academics" element={<AcademicsPage />} />
              <Route path="/grading" element={<GradingPage />} />
              <Route path="/lab" element={<LabRoute />} />
              <Route path="/agents" element={<AgentsPage />} />
              <Route path="/models" element={<ModelsPage />} />
              <Route path="/skills" element={<SkillsPage />} />
              <Route path="/scheduler" element={<SchedulerPage />} />
              <Route path="/privacy" element={<PrivacyPage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              {/* 兜底：未匹配路由重定向到 dashboard，避免空白页 */}
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Route>
          </Routes>
        </Suspense>
      </HashRouter>
    </ErrorBoundary>
  )
}
