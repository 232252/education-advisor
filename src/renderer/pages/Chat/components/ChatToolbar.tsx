// =============================================================
// 顶部工具栏 — Agent 选择器 + 模型配置 + 思考级别 + 清空按钮
// 纯 Agent 模式: 三者常驻显示
// 紧凑布局（窄于 768px）下同一组控件放进「对话设置」抽屉：竖排、带标签（compact）
// =============================================================

import { effectiveThinkingLevel, THINKING_LEVELS } from '@shared/thinking-levels'
import type { AgentListItem } from '@shared/types'
import { memo, type ReactNode, useState } from 'react'
import { Button } from '../../../components/Button'
import { ConfirmDialog } from '../../../components/ConfirmDialog'
import { ModelSelector } from '../../../components/ModelSelector'
import { tr, useT } from '../../../i18n'
import { cn } from '../../../lib/ui-utils'

interface ChatToolbarProps {
  /** 可用 Agent 列表（仅启用的） */
  enabledAgents: AgentListItem[]
  selectedAgentId: string
  onSelectAgent: (id: string) => void
  thinkingLevel: string
  /** 当前模型接受的档。null 时先列出全部。 */
  reasoningLevels: readonly string[] | null
  onThinkingLevelChange: (e: React.ChangeEvent<HTMLSelectElement>) => void
  selectedProvider: string
  selectedModel: string
  onModelSelect: (provider: string, model: string) => void
  onClearMessages: () => void
  /** 对话模式（DSH 行开关预设）；缺省 standard */
  chatMode?: string
  onModeChange?: (mode: string) => void
  /** 紧凑布局：控件竖排、各占一行，放进「对话设置」抽屉 */
  compact?: boolean
}

/** 思考档的显示顺序；只列出当前模型接受的那几档。文案在组件里用 t() 取 (见 thinkingLabels)。 */
const THINKING_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/** 对话模式 — DSH 行开关预设：普通 / 计划评审 / 代码编排 */
const MODE_ORDER = ['standard', 'plan', 'ptc'] as const

const SELECT_BASE =
  'bg-white border border-gray-300 dark:bg-surface-elevated dark:border-white/[0.08] rounded-lg text-xs text-gray-600 dark:text-gray-300'

/** 紧凑布局里的一格：标签在上、控件占满一行 */
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 text-xs font-medium text-gray-500 dark:text-gray-400">
      <span className="truncate" title={hint}>
        {label}
      </span>
      {children}
    </div>
  )
}

/** 顶部工具栏（Agent / 模型 / 思考级别 常驻） */
export const ChatToolbar = memo(function ChatToolbar({
  enabledAgents,
  selectedAgentId,
  onSelectAgent,
  thinkingLevel,
  reasoningLevels,
  onThinkingLevelChange,
  selectedProvider,
  selectedModel,
  onModelSelect,
  onClearMessages,
  chatMode,
  onModeChange,
  compact = false,
}: ChatToolbarProps) {
  const [confirmClear, setConfirmClear] = useState(false)
  const { t } = useT()
  const allowed = reasoningLevels ?? THINKING_LEVELS
  const shownThinking = effectiveThinkingLevel(thinkingLevel, allowed)
  const thinkingLabel = t('page.chat.thinking', '思考')
  const thinkingLevelAria = t('page.chat.toolbar.thinkingLevel', '思考级别')
  const thinkingLabels: Record<(typeof THINKING_ORDER)[number], string> = {
    off: t('page.chat.toolbar.think.off', '关'),
    minimal: t('page.chat.toolbar.think.minimal', '最少'),
    low: t('page.chat.toolbar.think.low', '低'),
    medium: t('page.chat.toolbar.think.medium', '中'),
    high: t('page.chat.toolbar.think.high', '高'),
    xhigh: t('page.chat.toolbar.think.xhigh', '最高'),
    max: t('page.chat.toolbar.think.max', '极限'),
  }
  const levelName = (level: string) =>
    thinkingLabels[level as (typeof THINKING_ORDER)[number]] ?? level
  // 所选档该模型没有时，下拉显示实际会发的那一档，提示写明原选的是什么、这一轮按什么发。
  // 不能关闭思考的模型（MiniMax-M3.1-Flash 等）没有「关」，最低可用档才是这一轮真正发出的。
  const thinkingTitle =
    shownThinking === thinkingLevel
      ? thinkingLevelAria
      : tr(
          'page.chat.toolbar.thinkingUnsupported',
          { wanted: levelName(thinkingLevel), actual: levelName(shownThinking) },
          '这个模型没有「{wanted}」这一档，这一轮按「{actual}」发送',
        )
  const modeLabels: Record<(typeof MODE_ORDER)[number], string> = {
    standard: t('page.chat.toolbar.mode.standard', '普通'),
    plan: t('page.chat.toolbar.mode.plan', '计划'),
    ptc: t('page.chat.toolbar.mode.ptc', '代码编排'),
  }
  const agentTitle = t('page.chat.toolbar.selectAgent', '选择 Agent')
  const modeLabel = t('page.chat.toolbar.modeAria', '对话模式')
  const modeTitle = t(
    'page.chat.toolbar.modeTitle',
    '对话模式：计划模式先出计划供你评审；代码编排让模型写代码批量调工具',
  )
  const clearLabel = t('page.chat.toolbar.clear', '清空')
  const clearTitle = t('page.chat.toolbar.clearTitle', '清空当前会话显示(不删除会话)')

  const agentSelect = (
    <select
      value={selectedAgentId}
      onChange={(e) => onSelectAgent(e.target.value)}
      className={cn(
        SELECT_BASE,
        'px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500/60 focus:border-transparent transition-colors',
        compact ? 'w-full py-2' : 'min-w-[160px]',
      )}
      title={agentTitle}
    >
      {enabledAgents.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name} — {a.role}
        </option>
      ))}
    </select>
  )
  const thinkingSelect = (
    <select
      value={shownThinking}
      onChange={onThinkingLevelChange}
      aria-label={thinkingLevelAria}
      className={cn(
        SELECT_BASE,
        'px-2 py-1.5 focus:outline-none focus:border-blue-500 transition-colors',
        compact && 'w-full py-2',
      )}
      title={thinkingTitle}
    >
      {THINKING_ORDER.filter((value) => allowed.includes(value)).map((value) => (
        <option key={value} value={value}>
          {thinkingLabel} {thinkingLabels[value]}
        </option>
      ))}
    </select>
  )
  const modeSelect = (
    <select
      value={chatMode ?? 'standard'}
      onChange={(e) => onModeChange?.(e.target.value)}
      aria-label={modeLabel}
      title={modeTitle}
      className={cn(
        SELECT_BASE,
        'px-2 py-1.5 focus:outline-none focus:border-blue-500 transition-colors',
        compact && 'w-full py-2',
      )}
    >
      {MODE_ORDER.map((value) => (
        <option key={value} value={value}>
          {modeLabels[value]}
        </option>
      ))}
    </select>
  )
  const clearButton = (
    <Button
      variant="ghost"
      onClick={() => setConfirmClear(true)}
      aria-label={t('page.chat.toolbar.clearAria', '清空当前会话显示')}
      title={clearTitle}
    >
      {clearLabel}
    </Button>
  )
  // 清空为不可逆操作(仅会话数据保留),需二次确认
  const confirmDialog = (
    <ConfirmDialog
      open={confirmClear}
      title={t('page.chat.toolbar.clearConfirmTitle', '清空当前会话')}
      message={t(
        'page.chat.toolbar.clearConfirmMessage',
        '确定要清空当前会话的消息显示吗?该操作无法撤销(会话记录本身不会被删除)。',
      )}
      confirmText={clearLabel}
      variant="danger"
      onConfirm={() => {
        setConfirmClear(false)
        onClearMessages()
      }}
      onCancel={() => setConfirmClear(false)}
    />
  )

  if (compact) {
    return (
      <div data-testid="chat-toolbar-compact" className="flex flex-col gap-4">
        <Field label={agentTitle}>{agentSelect}</Field>
        <Field label={t('page.chat.modelSelector.placeholder', '选择模型...')}>
          <ModelSelector
            selectedProvider={selectedProvider}
            selectedModel={selectedModel}
            onSelect={onModelSelect}
            fullWidth
          />
        </Field>
        <Field label={thinkingTitle}>{thinkingSelect}</Field>
        <Field label={modeLabel} hint={modeTitle}>
          {modeSelect}
        </Field>
        <div className="pt-2">{clearButton}</div>
        {confirmDialog}
      </div>
    )
  }

  return (
    <div className="flex items-center justify-between px-6 py-2 border-b border-gray-200/60 dark:border-white/[0.06] flex-wrap gap-2">
      <div className="flex items-center gap-3 flex-wrap">
        {/* Agent 选择器 — 常驻显示 */}
        {agentSelect}

        {/* 分隔线 */}
        <div className="h-4 w-px bg-gray-200 dark:bg-white/[0.08]" />

        {/* 模型配置 — 常驻显示 */}
        <ModelSelector
          selectedProvider={selectedProvider}
          selectedModel={selectedModel}
          onSelect={onModelSelect}
        />

        {thinkingSelect}

        {/* 对话模式 — DSH 行开关预设：普通 / 计划评审 / 代码编排 */}
        {modeSelect}
      </div>
      {clearButton}
      {confirmDialog}
    </div>
  )
})
