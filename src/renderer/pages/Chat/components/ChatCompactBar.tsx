// =============================================================
// ChatCompactBar — 紧凑布局下对话页的顶栏：会话 / 新对话 / 对话设置
// 桌面上这三样在左侧会话栏与顶部工具栏里；手机上收进两个全屏抽屉
//（会话列表、对话设置），对话区只剩消息与输入框。
// =============================================================

import { MessageSquare, Plus, Settings2 } from 'lucide-react'
import { memo } from 'react'
import { Button } from '../../../components/Button'
import { useT } from '../../../i18n'

interface ChatCompactBarProps {
  /** 当前会话标题；没有会话时为空 */
  sessionTitle: string
  onOpenSessions: () => void
  onCreateSession: () => void
  onOpenSettings: () => void
}

export const ChatCompactBar = memo(function ChatCompactBar({
  sessionTitle,
  onOpenSessions,
  onCreateSession,
  onOpenSettings,
}: ChatCompactBarProps) {
  const { t } = useT()
  const sessionsLabel = t('page.chat.sessions.title', '对话列表')
  return (
    <div
      data-testid="chat-compact-bar"
      className="flex h-12 flex-shrink-0 items-center gap-1 border-b border-gray-200/60 px-2 dark:border-white/[0.06]"
    >
      <button
        type="button"
        onClick={onOpenSessions}
        aria-label={sessionsLabel}
        data-testid="chat-compact-sessions"
        className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-white/[0.06]"
      >
        <MessageSquare size={18} className="flex-shrink-0" />
        <span className="truncate" data-testid="chat-compact-session-title">
          {sessionTitle || sessionsLabel}
        </span>
      </button>
      <Button
        variant="ghost"
        size="sm"
        onClick={onCreateSession}
        aria-label={t('page.chat.newConversation')}
        title={t('page.chat.newConversation')}
        className="w-10 px-0"
        data-testid="chat-compact-new"
      >
        <Plus size={18} />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={onOpenSettings}
        aria-label={t('page.chat.toolbar.settingsTitle', '对话设置')}
        title={t('page.chat.toolbar.settingsTitle', '对话设置')}
        className="w-10 px-0"
        data-testid="chat-compact-settings"
      >
        <Settings2 size={18} />
      </Button>
    </div>
  )
})
