// =============================================================
// 模型选择器组件 — 在聊天输入区选择 Provider + Model
// =============================================================

import { debugLog } from '@shared/debug'
import { isSubscriptionSku } from '@shared/subscription-sku'
import type { ModelInfo, ProviderInfo } from '@shared/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useCompactLayout } from '../hooks/useCompactLayout'
import { useT } from '../i18n'
import { getAPI } from '../lib/ipc-client'
import { arrayOrThrow } from '../lib/ipc-envelope'
import { cn } from '../lib/ui-utils'
import { toast } from '../stores/toastStore'

interface ModelSelectorProps {
  selectedProvider: string
  selectedModel: string
  onSelect: (providerId: string, modelId: string) => void
  /** 占满一行（紧凑布局的对话设置抽屉里用）；默认按内容宽、最宽 280px */
  fullWidth?: boolean
  /** 触发按钮上的文字；缺省显示当前模型（模型页的「当前模型」卡标题已经写着模型名） */
  label?: string
  /**
   * 没有选中项时要不要自动挑一个。对话页要（缺省）；模型页的「当前模型」卡不要——
   * 没选就是没选，自动挑的那个还会被写成 dsh 的当前模型。
   */
  autoSelect?: boolean
  /** 下拉面板贴按钮的哪一侧：按钮在卡片右上角时用 right，否则面板会伸出页面右缘 */
  panelAlign?: 'left' | 'right'
}

export function ModelSelector({
  selectedProvider,
  selectedModel,
  onSelect,
  fullWidth = false,
  label,
  autoSelect = true,
  panelAlign = 'left',
}: ModelSelectorProps) {
  const { t } = useT()
  const compact = useCompactLayout()
  const [open, setOpen] = useState(false)
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [models, setModels] = useState<Record<string, ModelInfo[]>>({})
  // 浏览中的厂商（点击左侧只切换右侧目录，不改已选定的对话路由）
  const [viewingProvider, setViewingProvider] = useState(selectedProvider)
  const modelsRef = useRef<Record<string, ModelInfo[]>>({})
  const [loading, setLoading] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)

  // 使用 ref 保存最新的 onSelect / selectedProvider / selectedModel，避免 useEffect 闭包捕获过期值
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  const selectedProviderRef = useRef(selectedProvider)
  selectedProviderRef.current = selectedProvider
  const selectedModelRef = useRef(selectedModel)
  selectedModelRef.current = selectedModel
  const autoSelectRef = useRef(autoSelect)
  autoSelectRef.current = autoSelect

  useEffect(() => {
    if (selectedProvider) setViewingProvider(selectedProvider)
  }, [selectedProvider])

  // 加载 providers
  // 点击外部关闭
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    if (open) document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [open])

  // P2-7 修复: 原来 loadModelsFor 在 useEffect 之后声明 (const TDZ),
  // useEffect 运行时抛 ReferenceError, 把整个 ChatPage 抹黑。提前到 useCallback。
  const loadModelsFor = useCallback(
    async (providerId: string, force = false): Promise<ModelInfo[]> => {
      // 使用 ref 缓存避免同一会话内重复请求，但 force=true 时跳过缓存
      if (modelsRef.current[providerId] && !force) return modelsRef.current[providerId]
      setLoading(true)
      try {
        const ms = await getAPI().ai.listModels(providerId)
        setModels((p) => {
          const updated = { ...p, [providerId]: ms }
          modelsRef.current = updated
          return updated
        })
        return ms
      } catch {
        return []
      } finally {
        setLoading(false)
      }
    },
    [],
  )

  // 选中项是挂载之后才到的(模型页的卡片先渲染、再读到 dsh 的当前模型):
  // 这时把它那边的目录拉下来,打开面板就能直接看到当前模型在哪
  useEffect(() => {
    if (selectedProvider && !modelsRef.current[selectedProvider]) {
      void loadModelsFor(selectedProvider)
    }
  }, [selectedProvider, loadModelsFor])

  useEffect(() => {
    let cancelled = false
    // 首次启动时这次调用会等运行组件解压完;解压失败回失败信封,走下面的 catch
    arrayOrThrow(getAPI().ai.listProviders(), 'ModelSelector')
      .then(async (data) => {
        if (cancelled) return

        // 显示所有有模型的 provider（不再按 hasApiKey 过滤）
        // 排除被用户隐藏的 provider
        // 这样即使没配置 API Key，用户也能看到可用的 provider 列表
        const allWithModels = data.filter((p) => p.modelCount > 0 && !p.hidden)
        const configured = allWithModels.filter((p: ProviderInfo) => p.hasApiKey)
        setProviders(allWithModels)

        debugLog(
          'chat',
          `ModelSelector providers: total=${data.length} withModels=${allWithModels.length} configured=${configured.length}`,
        )

        // 如果已有选中项（chatStore 非空），加载其模型即可，不覆盖
        if (selectedProviderRef.current && selectedModelRef.current) {
          await loadModelsFor(selectedProviderRef.current)
          return
        }
        if (!autoSelectRef.current) return

        // 否则：尝试从 settings 读取保存的默认模型
        let defaultProv = ''
        let defaultModel = ''
        try {
          const settings = await getAPI().settings.get()
          defaultProv = settings.models?.defaultProvider || ''
          defaultModel = settings.models?.highQualityModel || settings.models?.defaultModel || ''
        } catch {
          /* ignore */
        }

        // 优先使用 settings 中保存的默认 provider + model
        // 然后 fallback 到第一个已配置的 provider，再 fallback 到第一个有模型的 provider
        const target =
          configured.find((p) => p.id === defaultProv) ??
          allWithModels.find((p) => p.id === defaultProv) ??
          configured[0] ??
          allWithModels[0]

        if (target) {
          const ms = await loadModelsFor(target.id)
          if (cancelled) return
          // 防呆: await 期间用户可能已手动选择,复查 refs 不覆盖手选
          if (selectedProviderRef.current && selectedModelRef.current) return
          const targetModel =
            defaultModel && ms.find((m) => m.id === defaultModel) ? defaultModel : ms[0]?.id
          if (targetModel) onSelectRef.current(target.id, targetModel)
        } else {
          console.warn(
            '[ModelSelector] No providers available at all — getProviders() may be empty',
          )
        }
      })
      .catch((err) => {
        console.error('[ModelSelector] Failed to load providers:', err)
        toast.error(t('page.chat.modelSelector.loadFailed'))
      })
    return () => {
      cancelled = true
    }
  }, [loadModelsFor, t])

  const handleProviderClick = useCallback(
    (providerId: string) => {
      setViewingProvider(providerId)
      void loadModelsFor(providerId, true)
    },
    [loadModelsFor],
  )

  const handleModelClick = useCallback(
    (providerId: string, modelId: string) => {
      onSelect(providerId, modelId)
      setOpen(false)
    },
    [onSelect],
  )

  // 当前选中的显示文本
  const currentModel = models[selectedProvider]?.find((m) => m.id === selectedModel)
  const currentProvider = providers.find((p) => p.id === selectedProvider)
  const needsApiKey = currentProvider && !currentProvider.hasApiKey
  const displayText =
    label ??
    (currentModel
      ? `${currentProvider?.name ?? selectedProvider} / ${currentModel.name}${needsApiKey ? ` (${t('page.chat.modelSelector.needKey', '需配置 Key')})` : ''}`
      : selectedModel || t('page.chat.modelSelector.placeholder', '选择模型...'))

  return (
    <div className={fullWidth ? 'relative w-full' : 'relative'} ref={panelRef}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={cn(
          'flex items-center gap-1.5 bg-white border border-gray-300 dark:bg-surface-elevated dark:border-white/[0.08] rounded-lg px-3 py-1.5',
          'text-xs text-gray-600 dark:text-gray-300 hover:border-gray-400 dark:hover:border-gray-500 transition-colors',
          fullWidth ? 'w-full py-2' : 'max-w-[280px]',
          // 紧凑布局(手机、平板竖屏)下不低于 40px:这个触发按钮不走 btnStyle,原来只有 30px 上下(ADR 0015)。
          // 跟着 useCompactLayout 走, 不借 Tailwind 的 max-md: —— 平板竖屏已经过了 md, 却是紧凑布局(ADR 0025)
          compact && 'min-h-10',
          'truncate',
        )}
      >
        <svg
          className="w-4 h-4 flex-shrink-0 text-gray-500 dark:text-gray-400"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          role="img"
          aria-label={t('page.chat.modelSelector.ariaModel')}
        >
          <title>{t('page.chat.modelSelector.ariaModel')}</title>
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
          />
        </svg>
        <span className="truncate">{displayText}</span>
        <svg
          className={`w-3.5 h-3.5 flex-shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          role="img"
          aria-label={open ? t('common.collapse', '收起') : t('common.expand', '展开')}
        >
          <title>{open ? t('common.collapse', '收起') : t('common.expand', '展开')}</title>
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div
          className={cn(
            'absolute top-full mt-2 max-h-[400px] bg-white border border-gray-300 dark:bg-surface-elevated dark:border-white/[0.08]',
            'rounded-xl shadow-2xl overflow-hidden z-50',
            fullWidth ? 'w-full' : 'w-[480px] max-w-[calc(100vw-2rem)]',
            panelAlign === 'right' ? 'right-0' : 'left-0',
          )}
        >
          <div className="flex h-[400px]">
            {/* 左侧 Provider 列表 */}
            <div className="w-[180px] border-r border-gray-200 dark:border-white/[0.06] overflow-y-auto">
              <div className="px-3 py-2 text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider border-b border-gray-200 dark:border-white/[0.06]">
                Providers
              </div>
              {providers.length === 0 && (
                <div className="px-3 py-4 text-center text-xs text-gray-500 dark:text-gray-400">
                  {t('page.chat.modelSelector.noProviders', '无可用 Provider')}
                </div>
              )}
              {providers.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  onClick={() => handleProviderClick(p.id)}
                  className={`w-full text-left px-3 py-2 text-sm transition-colors ${
                    viewingProvider === p.id
                      ? 'bg-blue-600/20 text-blue-800 dark:text-blue-300 border-l-2 border-blue-500'
                      : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${p.hasApiKey ? 'bg-green-400' : 'bg-amber-400'}`}
                    />
                    <span className="truncate">{p.name}</span>
                  </div>
                  <span className="text-[10px] text-gray-600 dark:text-gray-400 ml-3.5">
                    {p.modelCount} models
                    {!p.hasApiKey ? t('page.chat.modelSelector.notConfigured') : ''}
                  </span>
                </button>
              ))}
            </div>

            {/* 右侧 Model 列表 */}
            <div className="flex-1 overflow-y-auto">
              <div className="px-3 py-2 text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider border-b border-gray-200 dark:border-white/[0.06]">
                Models
              </div>
              {loading ? (
                <div className="p-4 text-center text-gray-500 dark:text-gray-400 text-sm">
                  {t('page.chat.modelSelector.loading')}
                </div>
              ) : viewingProvider && models[viewingProvider] ? (
                models[viewingProvider].map((m) => (
                  <button
                    type="button"
                    key={m.id}
                    onClick={() => handleModelClick(viewingProvider, m.id)}
                    className={`w-full text-left px-3 py-2 transition-colors border-b border-gray-100 dark:border-white/[0.04] ${
                      selectedProvider === viewingProvider && selectedModel === m.id
                        ? 'bg-blue-600/20 text-blue-800 dark:text-blue-300'
                        : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium truncate">{m.name}</span>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        {m.supportsReasoning && (
                          <span className="text-[10px] bg-blue-500/20 text-blue-800 dark:text-blue-300 px-1 rounded">
                            R
                          </span>
                        )}
                        <span className="text-[10px] text-gray-600 dark:text-gray-400 font-mono">
                          {(m.contextWindow / 1000).toFixed(0)}K
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 mt-0.5">
                      <span className="text-[10px] text-gray-600 dark:text-gray-400 font-mono">
                        {m.api}
                      </span>
                      <span className="text-[10px] text-gray-600 dark:text-gray-400">
                        {isSubscriptionSku(m) &&
                        m.costPerInputToken === 0 &&
                        m.costPerOutputToken === 0
                          ? t('models.cost.subscription', '按套餐')
                          : `$${((m.costPerInputToken + m.costPerOutputToken) * 1_000_000).toFixed(2)}/M`}
                      </span>
                    </div>
                  </button>
                ))
              ) : (
                <div className="p-4 text-center text-gray-500 dark:text-gray-400 text-sm">
                  {t('page.chat.modelSelector.selectProvider', '选择一个 Provider 查看模型')}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
