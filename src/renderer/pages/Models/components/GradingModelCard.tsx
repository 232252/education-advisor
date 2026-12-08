// =============================================================
// GradingModelCard — AI 批改作业(改卷)的模型卡(模型页)
// 只列出支持图像输入(视觉)的模型;不单独配置时跟随当前模型(dsh 的 agent-default-model),
// 与主进程 resolveGradingModelIds 的回退一致。这里把「跟随的是谁、它收不收图片」写出来。
// 写 settings.grading.{provider,model,provider2,model2}(dotPath 已在 default-settings.json 声明)。
// 这张卡排在服务商列表上面,不等列表加载完就画(providersLoading):列表还在路上时
// 单独配置的那一家写「加载模型中」,不闪「暂无已知视觉模型」。
// =============================================================

import type { ModelInfo, ProviderInfo } from '@shared/types'
import { memo, type ReactNode, useEffect, useRef, useState } from 'react'
import { useAutoDismiss } from '../../../hooks/useAutoDismiss'
import { tr, useT } from '../../../i18n'
import { getAPI } from '../../../lib/ipc-client'
import { btnStyle, cn, INPUT_BASE } from '../../../lib/ui-utils'
import { useCurrentModel, useModelInfo } from '../hooks/useCurrentModel'
import { formatCost } from '../lib/format'

interface GradingModelCardProps {
  providers: ProviderInfo[]
  modelsMap: Record<string, ModelInfo[]>
  modelsLoading: Record<string, boolean>
  /** 服务商列表自己还在加载(这张卡不等它) */
  providersLoading?: boolean
  onRefreshModels: (providerId: string) => Promise<void>
}

export const GradingModelCard = memo(function GradingModelCard({
  providers,
  modelsMap,
  modelsLoading,
  providersLoading = false,
  onRefreshModels,
}: GradingModelCardProps) {
  const { t } = useT()
  const [provider, setProvider] = useState('')
  const [model, setModel] = useState('')
  const [provider2, setProvider2] = useState('')
  const [model2, setModel2] = useState('')
  const [saveToast, setSaveToast] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [refreshing2, setRefreshing2] = useState(false)
  const setSaveToastAuto = useAutoDismiss<string>(setSaveToast, '', 3000)
  const initialLoadDone = useRef(false)

  useEffect(() => {
    if (initialLoadDone.current) return
    initialLoadDone.current = true
    void (async () => {
      try {
        const settings = await getAPI().settings.get()
        setProvider(settings?.grading?.provider || '')
        setModel(settings?.grading?.model || '')
        setProvider2(settings?.grading?.provider2 || '')
        setModel2(settings?.grading?.model2 || '')
      } catch (err) {
        console.error('[GradingModelCard] Failed to load settings:', err)
      }
    })()
  }, [])

  // 跟随的是谁:与主进程的回退同一条取法(dsh 的当前模型,没有时回落到旧设置)
  const { current, loaded } = useCurrentModel()
  const { info, ready } = useModelInfo(current)
  const currentProviderName =
    providers.find((p) => p.id === current.provider)?.name ?? current.provider

  const configuredProviders = providers.filter((p) => p.hasApiKey)
  // 视觉模型过滤: supportsImage 由静态注册表的 input 能力映射(自定义模型无此标记)
  const visionModels = (provider ? (modelsMap[provider] ?? []) : []).filter(
    (m) => m.supportsImage === true,
  )
  const isLoadingModels = provider ? (modelsLoading[provider] ?? false) : false
  // 服务商列表还没回来时 modelsMap 本来就是空的:这时候也算「在加载」
  const waitingModels = providersLoading || isLoadingModels

  const save = async (path: string, value: string) => {
    try {
      await getAPI().settings.set(path, value)
      setSaveToastAuto('ok', 2000)
    } catch (err) {
      console.error(`[GradingModelCard] Failed to save ${path}:`, err)
      setSaveToastAuto('error', 3000)
    }
  }

  const handleProviderChange = (value: string) => {
    setProvider(value)
    setModel('')
    void save('grading.provider', value)
    void save('grading.model', '')
    if (value) void onRefreshModels(value)
  }

  const handleModelChange = (value: string) => {
    setModel(value)
    void save('grading.model', value)
  }

  // 双评第二模型(独立 provider/model;换 provider 时清模型)
  const visionModels2 = (provider2 ? (modelsMap[provider2] ?? []) : []).filter(
    (m) => m.supportsImage === true,
  )
  const isLoadingModels2 = provider2 ? (modelsLoading[provider2] ?? false) : false
  const waitingModels2 = providersLoading || isLoadingModels2

  const handleProvider2Change = (value: string) => {
    setProvider2(value)
    setModel2('')
    void save('grading.provider2', value)
    void save('grading.model2', '')
    if (value) void onRefreshModels(value)
  }

  const handleModel2Change = (value: string) => {
    setModel2(value)
    void save('grading.model2', value)
  }

  const handleRefresh2 = async () => {
    if (!provider2) return
    setRefreshing2(true)
    try {
      await onRefreshModels(provider2)
    } finally {
      setRefreshing2(false)
    }
  }

  const handleRefresh = async () => {
    if (!provider) return
    setRefreshing(true)
    try {
      await onRefreshModels(provider)
    } finally {
      setRefreshing(false)
    }
  }

  // 没单独配置时:写明跟随的是哪个模型、它收不收图片(批改要看试卷图片)
  let followState: ReactNode = null
  if (loaded && current.model && ready) {
    followState = info?.supportsImage ? (
      <span className="text-green-800 dark:text-green-300">
        {t('page.grading.model.followingVision', '（支持图片）')}
      </span>
    ) : (
      <span className="text-amber-800 dark:text-amber-300">
        {t(
          'page.grading.model.followingNoVision',
          '当前模型不支持图片输入——批改前请在下面单独选一个支持图片的模型。',
        )}
      </span>
    )
  }

  return (
    <div className="bg-gray-50 dark:bg-surface-elevated border border-gray-200 dark:border-white/[0.06] rounded-xl p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <h2 className="font-semibold text-lg">
            {t('page.grading.model.title', '批改作业模型（AI 改卷）')}
          </h2>
          <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
            {t(
              'page.grading.model.desc',
              '批改要看试卷图片，需要一个支持图片输入的模型；不单独选就跟随当前模型。',
            )}
          </p>
        </div>
        {saveToast && (
          <span
            className={`text-xs px-2.5 py-1 rounded-full transition-opacity ${
              saveToast === 'ok'
                ? 'bg-green-500/20 text-green-800 dark:text-green-300'
                : 'bg-red-500/20 text-red-800 dark:text-red-300'
            }`}
          >
            {saveToast === 'ok'
              ? t('page.models.default.saved')
              : t('page.models.default.saveFailed')}
          </span>
        )}
      </div>

      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <span className="shrink-0 text-sm text-gray-700 dark:text-gray-300">
            {t('page.grading.model.provider', '服务商')}
          </span>
          <select
            aria-label={t('page.grading.model.provider', '服务商')}
            value={provider}
            onChange={(e) => handleProviderChange(e.target.value)}
            className={cn(INPUT_BASE, 'w-full max-w-80')}
          >
            <option value="">{t('page.grading.model.follow', '跟随当前模型')}</option>
            {configuredProviders.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {!provider && (loaded || current.model) && (
          <p
            className="-mt-2 text-xs text-gray-600 dark:text-gray-400"
            data-testid="grading-follow"
          >
            {current.model &&
              tr(
                'page.grading.model.following',
                { provider: currentProviderName, model: info?.name ?? current.model },
                '现在跟随：{provider} / {model}',
              )}
            {!loaded
              ? null
              : current.model
                ? followState
                : t('page.grading.model.followingNone', '还没有选当前模型。')}
          </p>
        )}

        {provider && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="text-xs text-gray-600 dark:text-gray-400">
                {waitingModels
                  ? t('page.models.provider.loadingModels')
                  : tr('page.models.default.modelsAvailable', { count: visionModels.length })}
              </span>
              <button
                type="button"
                onClick={handleRefresh}
                disabled={refreshing || waitingModels}
                className={btnStyle('secondary')}
                aria-label={t('page.models.default.refresh', '刷新模型列表')}
              >
                {refreshing || waitingModels
                  ? t('page.models.default.refreshing')
                  : t('page.models.default.refreshList')}
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span className="shrink-0 text-sm text-gray-700 dark:text-gray-300">
                {t('page.grading.model.pick', '视觉模型')}
              </span>
              <select
                aria-label={t('page.grading.model.pick', '视觉模型')}
                value={model}
                onChange={(e) => handleModelChange(e.target.value)}
                disabled={visionModels.length === 0}
                className={cn(INPUT_BASE, 'w-full max-w-80')}
              >
                <option value="">{t('common.select', '请选择...')}</option>
                {visionModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {tr('page.models.default.optionCost', {
                      name: m.name,
                      in: formatCost(m.costPerInputToken, m),
                      out: formatCost(m.costPerOutputToken, m),
                    })}
                  </option>
                ))}
              </select>
            </div>
            {visionModels.length === 0 && !waitingModels && (
              <p className="text-xs text-amber-800 dark:text-amber-300">
                {t('page.grading.model.noVision', '该服务商暂无已知视觉模型（可刷新或更换服务商）')}
              </p>
            )}
          </>
        )}

        <div className="border-t border-gray-200 pt-4 dark:border-white/[0.06]">
          <div className="mb-3">
            <h3 className="text-sm font-semibold">
              {t('page.grading.model.secondTitle', '第二模型（双评批改用）')}
            </h3>
            <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
              {t(
                'page.grading.model.secondDesc',
                '「双评」批改模式的第二位阅卷 AI，与主模型独立批改后交叉比对；不配置时双评任务无法启动',
              )}
            </p>
          </div>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span className="shrink-0 text-sm text-gray-700 dark:text-gray-300">
                {t('page.grading.model.secondProvider', '第二模型的服务商')}
              </span>
              <select
                aria-label={t('page.grading.model.secondProvider', '第二模型的服务商')}
                value={provider2}
                onChange={(e) => handleProvider2Change(e.target.value)}
                className={cn(INPUT_BASE, 'w-full max-w-80')}
              >
                <option value="">{t('page.grading.model.secondNone', '不配置（禁用双评）')}</option>
                {configuredProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            {provider2 && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <span className="text-xs text-gray-600 dark:text-gray-400">
                    {waitingModels2
                      ? t('page.models.provider.loadingModels')
                      : tr('page.models.default.modelsAvailable', { count: visionModels2.length })}
                  </span>
                  <button
                    type="button"
                    onClick={handleRefresh2}
                    disabled={refreshing2 || waitingModels2}
                    className={btnStyle('secondary')}
                    aria-label={t('page.models.default.refresh', '刷新模型列表')}
                  >
                    {refreshing2 || waitingModels2
                      ? t('page.models.default.refreshing')
                      : t('page.models.default.refreshList')}
                  </button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <span className="shrink-0 text-sm text-gray-700 dark:text-gray-300">
                    {t('page.grading.model.pick', '视觉模型')}
                  </span>
                  <select
                    aria-label={t('page.grading.model.secondPick', '第二模型的视觉模型')}
                    value={model2}
                    onChange={(e) => handleModel2Change(e.target.value)}
                    disabled={visionModels2.length === 0}
                    className={cn(INPUT_BASE, 'w-full max-w-80')}
                  >
                    <option value="">{t('common.select', '请选择...')}</option>
                    {visionModels2.map((m) => (
                      <option key={m.id} value={m.id}>
                        {tr('page.models.default.optionCost', {
                          name: m.name,
                          in: formatCost(m.costPerInputToken, m),
                          out: formatCost(m.costPerOutputToken, m),
                        })}
                      </option>
                    ))}
                  </select>
                </div>
                {visionModels2.length === 0 && !waitingModels2 && (
                  <p className="text-xs text-amber-800 dark:text-amber-300">
                    {t(
                      'page.grading.model.noVision',
                      '该服务商暂无已知视觉模型（可刷新或更换服务商）',
                    )}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
})
