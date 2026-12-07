// =============================================================
// ProviderEditor — 服务商展开后的编辑卡(从 ProviderCard 拆出)
// API Key(复用设置页的 SecretInput)→ 测试连接的结果 → 操作(刷新模型 / 隐藏)→ 模型表 → 添加自定义模型。
// 桌面:贴在这一行下面;紧凑布局:整张卡放进全屏抽屉(由 ModelsPage 用 Sheet 包)。
// =============================================================

import type { ModelInfo, ProviderInfo } from '@shared/types'
import { tr, useT } from '../../../i18n'
import { btnStyle, cn, formatDateTime } from '../../../lib/ui-utils'
import type { ProviderTestState } from '../hooks/useModelsData'
import { ApiKeyField } from './ApiKeyField'
import { ModelTable } from './ModelTable'
import { ProviderError } from './ProviderError'

/** kind → 染色(info/testing 为中性色 — 旧按子串判定的'测试中显红'缺陷顺带修复) */
const TEST_TONE: Record<ProviderTestState['kind'], string> = {
  ok: 'text-green-600 dark:text-green-400',
  error: 'text-red-600 dark:text-red-400',
  info: 'text-gray-500 dark:text-gray-400',
  testing: 'text-gray-500 dark:text-gray-400',
}

interface ProviderEditorProps {
  provider: ProviderInfo
  models: ModelInfo[]
  modelsLoading: boolean
  apiKeyInput: string
  testResult?: ProviderTestState
  onApiKeyChange: (providerId: string, value: string) => void
  onTest: (providerId: string) => void
  onDeleteKey: (providerId: string) => void
  onOAuthLogin?: (providerId: string) => void
  onRefreshModels?: (providerId: string) => void
  onHideProvider?: (providerId: string) => void
  /** 已隐藏的服务商在这里恢复(以前在单独的「已隐藏」列表里) */
  onUnhideProvider?: (providerId: string) => void
  onAddCustomModel?: (providerId: string, modelId: string) => void
  onUpdateCustomModel?: (
    providerId: string,
    modelId: string,
    updates: Record<string, unknown>,
  ) => undefined | boolean | Promise<undefined | boolean>
  onDeleteCustomModel?: (providerId: string, modelId: string) => void
  refreshTime?: number
  /** 紧凑布局:模型表改成卡片、按钮各占一行 */
  compact?: boolean
}

export function ProviderEditor({
  provider: p,
  models,
  modelsLoading,
  apiKeyInput,
  testResult,
  onApiKeyChange,
  onTest,
  onDeleteKey,
  onOAuthLogin,
  onRefreshModels,
  onHideProvider,
  onUnhideProvider,
  onAddCustomModel,
  onUpdateCustomModel,
  onDeleteCustomModel,
  refreshTime,
  compact = false,
}: ProviderEditorProps) {
  const { t } = useT()
  return (
    <div
      className={cn(
        // 上边框由列表的 divide-y 画(这一行自己的分隔线),这里再画一条会叠成双线
        'bg-white/60 p-4 dark:bg-surface-primary/40',
        'space-y-4',
      )}
    >
      {/* API Key 管理 */}
      <div className="space-y-2">
        <ApiKeyField
          provider={p}
          value={apiKeyInput}
          onChange={(value) => onApiKeyChange(p.id, value)}
          onTest={() => onTest(p.id)}
          onDeleteKey={() => onDeleteKey(p.id)}
          onOAuthLogin={onOAuthLogin}
          compact={compact}
        />
        {testResult?.kind === 'error' && testResult.key === 'page.models.test.fail' ? (
          // 连接测试失败:厂商原文是一大段 JSON,先归类成一句人话,原文折叠在「详情」里
          <ProviderError error={String(testResult.vars?.err ?? '')} />
        ) : (
          testResult && (
            <div className={`text-xs ${TEST_TONE[testResult.kind]}`}>
              {tr(testResult.key, testResult.vars ?? {})}
            </div>
          )
        )}
      </div>

      {/* 服务商操作 */}
      <div
        className={cn('flex gap-2 items-center flex-wrap', compact && 'flex-col !items-stretch')}
      >
        {p.hasApiKey && onRefreshModels && (
          <button
            type="button"
            onClick={() => onRefreshModels(p.id)}
            className={cn(
              btnStyle('secondary'),
              'text-xs bg-green-600/20 hover:bg-green-600/40 text-green-500 dark:text-green-400',
            )}
          >
            {t('page.models.provider.refreshModels')}
          </button>
        )}
        {p.hidden && onUnhideProvider ? (
          <button
            type="button"
            onClick={() => onUnhideProvider(p.id)}
            className={cn(btnStyle('secondary'), 'text-xs')}
          >
            {t('page.models.hidden.unhide')}
          </button>
        ) : (
          onHideProvider && (
            <button
              type="button"
              onClick={() => onHideProvider(p.id)}
              className={cn(btnStyle('secondary'), 'text-xs')}
            >
              {t('page.models.provider.hideProvider', '隐藏这家服务商')}
            </button>
          )
        )}
        {refreshTime !== undefined && refreshTime > 0 && (
          <span className="text-[10px] text-gray-400 dark:text-gray-500">
            {t('page.models.provider.lastRefresh', '最近刷新')}: {formatDateTime(refreshTime)}
          </span>
        )}
      </div>

      {/* 模型表 */}
      <ModelTable
        provider={p}
        models={models}
        modelsLoading={modelsLoading}
        compact={compact}
        onAddCustomModel={onAddCustomModel}
        onUpdateCustomModel={onUpdateCustomModel}
        onDeleteCustomModel={onDeleteCustomModel}
      />
    </div>
  )
}
