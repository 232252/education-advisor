// =============================================================
// CurrentModelCard — 模型页顶部的「当前模型」卡
// 数据只有两处:dsh 的当前模型(agent-default-model)与目录,取法在 hooks/useCurrentModel。
// 旧设置里的高质量 / 低成本双槽位不再出现在界面上,只当没有 dsh 路由时的回退。
// 「更换模型」写回 dsh 的当前模型;「默认思考档位」写 chat.thinkingLevel(与对话工具栏同一个键)。
// 两样改完都同步进对话的店:不用重启,回到对话页就是新模型、新档位。
// =============================================================

import { providerDisplayName } from '@shared/provider-labels'
import { effectiveThinkingLevel, THINKING_LEVELS } from '@shared/thinking-levels'
import type { ProviderInfo } from '@shared/types'
import { memo, useCallback, useEffect, useState } from 'react'
import { ModelSelector } from '../../../components/ModelSelector'
import { useAutoDismiss } from '../../../hooks/useAutoDismiss'
import { useCompactLayout } from '../../../hooks/useCompactLayout'
import { tr, useT } from '../../../i18n'
import type { ModelSelection } from '../../../lib/current-model'
import { getAPI } from '../../../lib/ipc-client'
import { useThinkingLevelNames } from '../../../lib/thinking-level-names'
import { cn, INPUT_BASE } from '../../../lib/ui-utils'
import { useChatStore } from '../../../stores/chat/store'
import { toast } from '../../../stores/toastStore'
import { useCurrentModel, useModelInfo } from '../hooks/useCurrentModel'
import { formatCost } from '../lib/format'

interface CurrentModelCardProps {
  /** 列表页已加载的服务商,用来显示服务商名;缺省用共享的名称表,再不行显示 id */
  providers?: ProviderInfo[]
}

const EMPTY_PROVIDERS: ProviderInfo[] = []

/** 目录里没有默认档位设置时与主进程同口径(agent/execution.ts) */
const DEFAULT_THINKING_LEVEL = 'medium'

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(0)}K`
  return String(tokens)
}

export const CurrentModelCard = memo(function CurrentModelCard({
  providers = EMPTY_PROVIDERS,
}: CurrentModelCardProps) {
  const { t } = useT()
  const levelName = useThinkingLevelNames()
  const compact = useCompactLayout()
  const { current, loaded } = useCurrentModel()
  /** 教师在这张卡里换了模型之后,以换成的为准 */
  const [picked, setPicked] = useState<ModelSelection | null>(null)
  const { provider, model } = picked ?? current
  const { info, ready } = useModelInfo({ provider, model })
  const [savedLevel, setSavedLevel] = useState(DEFAULT_THINKING_LEVEL)
  const [saveToast, setSaveToast] = useState('')
  const setSaveToastAuto = useAutoDismiss<string>(setSaveToast, '', 3000)

  // 默认思考档位:读设置里的 chat.thinkingLevel(与对话工具栏同一个键)
  useEffect(() => {
    let cancelled = false
    getAPI()
      .settings.get()
      .then((settings) => {
        if (!cancelled) setSavedLevel(settings?.chat?.thinkingLevel || DEFAULT_THINKING_LEVEL)
      })
      .catch((err) => {
        console.warn('[CurrentModelCard] Failed to load chat.thinkingLevel:', err)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const providerName =
    providers.find((p) => p.id === provider)?.name ?? providerDisplayName(provider, provider)
  const hasSelection = Boolean(provider && model)
  // 目录里有档位表就只列它支持的档;没有这个模型(自定义)时无从判断,按全部列出、按名字发送
  const levels: readonly string[] = ready
    ? (info?.reasoningLevels ?? THINKING_LEVELS)
    : THINKING_LEVELS
  const shownLevel = effectiveThinkingLevel(savedLevel, levels)

  const handleLevelChange = async (value: string) => {
    const previous = savedLevel
    setSavedLevel(value)
    try {
      const result = await getAPI().settings.set('chat.thinkingLevel', value)
      if (!result.success) {
        setSavedLevel(previous)
        setSaveToastAuto('error', 3000)
        return
      }
      setSaveToastAuto('ok', 2000)
      // 同步到对话的店:回到对话页就是新档位
      useChatStore.getState().setThinkingLevel(value)
    } catch (err) {
      console.error('[CurrentModelCard] Failed to save chat.thinkingLevel:', err)
      setSavedLevel(previous)
      setSaveToastAuto('error', 3000)
    }
  }

  const handleSelect = useCallback(
    async (providerId: string, modelId: string) => {
      try {
        const result = (await getAPI().ai.selectDshRoute({
          provider: providerId,
          model: modelId,
        })) as { success?: boolean; error?: string }
        // batch110 同型:主进程把失败折成 {success:false} 信封,不抛错——不查就会显示「已保存」
        if (result.success === false) {
          console.warn('[CurrentModelCard] selectDshRoute rejected:', result.error)
          setSaveToastAuto('error', 3000)
          toast.error(
            tr(
              'page.models.current.saveFailed',
              { err: result.error ?? '' },
              '当前模型没有保存上：{err}',
            ),
          )
          return
        }
        setPicked({ provider: providerId, model: modelId })
        setSaveToastAuto('ok', 2000)
        // 同步到对话的店:回到对话页就是新模型
        useChatStore.getState().setModel(providerId, modelId)
      } catch (err) {
        console.error('[CurrentModelCard] Failed to select model:', err)
        setSaveToastAuto('error', 3000)
        toast.error(
          tr('page.models.current.saveFailed', { err: String(err) }, '当前模型没有保存上：{err}'),
        )
      }
    },
    [setSaveToastAuto],
  )

  // 一句说明:目录还没到 → 先不说话;目录里没有 → 按名字发;
  // 存的那一档这个模型没有 → 写明原选的是什么、实际按什么发
  let levelNote = ''
  if (hasSelection && ready) {
    levelNote = !info
      ? t('page.models.current.noCatalog', '目录里没有这个模型，档位按名字原样发送。')
      : shownLevel !== savedLevel
        ? tr(
            'page.models.current.thinkingFallback',
            { wanted: levelName(savedLevel), actual: levelName(shownLevel) },
            '这个模型没有「{wanted}」这一档，实际按「{actual}」发送。',
          )
        : t('page.models.current.thinkingHint', '新开一轮对话时用它；对话工具栏里随时可以改。')
  }

  const selector = (
    <ModelSelector
      selectedProvider={provider}
      selectedModel={model}
      onSelect={handleSelect}
      label={
        hasSelection
          ? t('page.models.current.change', '更换模型')
          : t('page.models.current.pick', '选择模型')
      }
      autoSelect={false}
      fullWidth={compact}
      panelAlign={compact ? 'left' : 'right'}
    />
  )

  return (
    <section
      aria-label={t('page.models.current.title', '当前模型')}
      className="rounded-xl border border-blue-200 bg-blue-50/50 p-5 dark:border-blue-500/20 dark:bg-surface-elevated"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-medium text-gray-500 dark:text-gray-400">
            {t('page.models.current.title', '当前模型')}
          </h2>
          {hasSelection ? (
            <>
              <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2 text-xl font-semibold">
                <span className="truncate">{providerName}</span>
                <span className="text-gray-400">·</span>
                <span className="truncate" title={model}>
                  {info?.name ?? model}
                </span>
              </div>
              {info && (
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
                  <span>
                    {t('page.models.current.context', '上下文')}{' '}
                    <span className="font-mono text-gray-700 dark:text-gray-300">
                      {formatTokens(info.contextWindow)}
                    </span>
                  </span>
                  <span>
                    {t('page.models.current.maxOutput', '最大输出')}{' '}
                    <span className="font-mono text-gray-700 dark:text-gray-300">
                      {formatTokens(info.maxOutputTokens)}
                    </span>
                  </span>
                  {info.supportsImage && (
                    <span className="text-green-600 dark:text-green-400">
                      {t('page.models.current.supportsImage', '支持图片')}
                    </span>
                  )}
                  <span>
                    {info.supportsReasoning
                      ? tr(
                          'page.models.current.reasoningLevels',
                          { levels: levels.map(levelName).join(' / ') },
                          '思考 {levels}',
                        )
                      : t('page.models.current.noReasoning', '不推理')}
                  </span>
                  <span className="font-mono">
                    {tr(
                      'page.models.current.cost',
                      {
                        in: formatCost(info.costPerInputToken, info),
                        out: formatCost(info.costPerOutputToken, info),
                      },
                      '输入 {in} / 输出 {out}',
                    )}
                  </span>
                </div>
              )}
            </>
          ) : loaded ? (
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              {t('page.models.current.none', '还没有选当前模型')}
              <span className="ml-2">
                {t('page.models.current.noneHint', '对话和批改都用它；点「选择模型」挑一个。')}
              </span>
            </p>
          ) : null}
        </div>
        <div className="flex flex-shrink-0 items-center gap-3">
          {saveToast && (
            <span
              className={cn(
                'rounded-full px-2.5 py-1 text-xs transition-opacity',
                saveToast === 'ok'
                  ? 'bg-green-500/20 text-green-600 dark:text-green-400'
                  : 'bg-red-500/20 text-red-600 dark:text-red-400',
              )}
            >
              {saveToast === 'ok'
                ? t('page.models.default.saved')
                : t('page.models.default.saveFailed')}
            </span>
          )}
          {!compact && selector}
        </div>
      </div>
      {/* 手机上选择器占满一行:下拉面板跟着占满,不会伸出屏幕右缘 */}
      {compact && <div className="mt-3">{selector}</div>}

      {/* 默认思考档位:写 chat.thinkingLevel,与对话工具栏、智能体同一个键 */}
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-blue-200 pt-4 dark:border-white/[0.06]">
        <label
          htmlFor="current-model-thinking"
          className="text-sm text-gray-700 dark:text-gray-300"
        >
          {t('page.models.current.thinkingLevel', '默认思考档位')}
        </label>
        <select
          id="current-model-thinking"
          aria-label={t('page.models.current.thinkingLevel', '默认思考档位')}
          value={shownLevel}
          onChange={(e) => void handleLevelChange(e.target.value)}
          disabled={!hasSelection}
          className={cn(INPUT_BASE, 'w-40')}
        >
          {levels.map((level) => (
            <option key={level} value={level}>
              {levelName(level)}
            </option>
          ))}
        </select>
        {levelNote && (
          <span className="min-w-0 flex-1 text-xs text-gray-500 dark:text-gray-400">
            {levelNote}
          </span>
        )}
      </div>
    </section>
  )
})
