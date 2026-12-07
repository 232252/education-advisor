// =============================================================
// 模型与对话页面 (编排层)
// 顶部「当前模型」卡(dsh 的当前模型 + 默认思考档位)→ 本地模型 → 批改作业模型
// → 服务商列表(展开查看模型详情、管理 API Key)→ 折叠的「高级」(dsh 路由映射)
// 数据/动作: hooks/useModelsData.ts
// UI 块: components/CurrentModelCard / ProviderGroup / HiddenProviderList / AgentRuntimeConfig
// =============================================================

import { useCallback, useState } from 'react'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { PageHeader } from '../../components/PageHeader'
import { CardSkeleton } from '../../components/Skeleton'
import { tr, useT } from '../../i18n'
import { btnStyle, cn, INPUT_BASE } from '../../lib/ui-utils'
import { AgentRuntimeConfig } from './components/AgentRuntimeConfig'
import { CurrentModelCard } from './components/CurrentModelCard'
import { GradingModelCard } from './components/GradingModelCard'
import { HiddenProviderList } from './components/HiddenProviderList'
import { ProviderGroup } from './components/ProviderGroup'
import { useModelsData } from './hooks/useModelsData'
import { LocalModelsSection } from './LocalModelsSection'

export function ModelsPage() {
  const { t } = useT()
  const {
    providers,
    loading,
    expandedProvider,
    modelsMap,
    modelsLoading,
    refreshTime,
    refreshModels,
    apiKeyInputs,
    testResults,
    searchTerm,
    setSearchTerm,
    configuredProviders,
    unconfiguredProviders,
    hiddenProviders,
    loadProviders,
    handleExpand,
    handleTestConnection,
    handleDeleteApiKey,
    handleOAuthLogin,
    handleHideProvider,
    handleUnhideProvider,
    handleAddCustomModel,
    handleUpdateCustomModel,
    handleDeleteCustomModel,
    handleApiKeyChange,
  } = useModelsData()

  // M3 修复: 删除 API Key / 删除自定义模型属危险操作,先经 ConfirmDialog 确认再执行
  type PendingDelete =
    | { type: 'apiKey'; providerId: string }
    | { type: 'customModel'; providerId: string; modelId: string }
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)

  const confirmDeleteApiKey = useCallback(
    (providerId: string) => setPendingDelete({ type: 'apiKey', providerId }),
    [],
  )
  const confirmDeleteCustomModel = useCallback(
    (providerId: string, modelId: string) =>
      setPendingDelete({ type: 'customModel', providerId, modelId }),
    [],
  )
  const executePendingDelete = useCallback(() => {
    if (!pendingDelete) return
    if (pendingDelete.type === 'apiKey') {
      handleDeleteApiKey(pendingDelete.providerId)
    } else {
      handleDeleteCustomModel(pendingDelete.providerId, pendingDelete.modelId)
    }
    setPendingDelete(null)
  }, [pendingDelete, handleDeleteApiKey, handleDeleteCustomModel])

  return (
    <div className="h-full overflow-y-auto animate-fade-in">
      <PageHeader
        title={t('page.models.title')}
        size="md"
        actions={
          <>
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={t('page.models.searchPlaceholder', '搜索服务商…')}
              className={cn('w-full max-w-64', INPUT_BASE)}
            />
            <button
              type="button"
              onClick={loadProviders}
              aria-label={t('common.refresh', '刷新')}
              className={btnStyle('secondary')}
            >
              {t('common.refresh', '刷新')}
            </button>
          </>
        }
      />
      <div className="p-6">
        {/* 当前模型:只认 dsh 的当前模型;默认思考档位与对话工具栏同一个键 */}
        <CurrentModelCard providers={providers} />

        <div className="mt-6">
          <LocalModelsSection />
        </div>

        {loading ? (
          <div className="mt-6 space-y-2">
            {Array.from({ length: 4 }).map((_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 骨架屏静态元素，不会重排序
              <CardSkeleton key={`provider-${i}`} />
            ))}
          </div>
        ) : (
          <div className="mt-6 space-y-6">
            {/* AI 批改作业的模型(视觉过滤);不单独选就跟随当前模型 */}
            <GradingModelCard
              providers={providers}
              modelsMap={modelsMap}
              modelsLoading={modelsLoading}
              onRefreshModels={refreshModels}
            />

            {/* 已配置的 Providers */}
            {configuredProviders.length > 0 && (
              <ProviderGroup
                title={tr(
                  'page.models.section.configured',
                  { count: String(configuredProviders.length) },
                  '已配置 ({count})',
                )}
                titleClassName="text-green-500 dark:text-green-400"
                providers={configuredProviders}
                expandedProvider={expandedProvider}
                modelsMap={modelsMap}
                modelsLoading={modelsLoading}
                apiKeyInputs={apiKeyInputs}
                testResults={testResults}
                refreshTime={refreshTime}
                onExpand={handleExpand}
                onApiKeyChange={handleApiKeyChange}
                onTest={handleTestConnection}
                onDeleteKey={confirmDeleteApiKey}
                onOAuthLogin={handleOAuthLogin}
                onRefreshModels={refreshModels}
                onHideProvider={handleHideProvider}
                onAddCustomModel={handleAddCustomModel}
                onUpdateCustomModel={handleUpdateCustomModel}
                onDeleteCustomModel={confirmDeleteCustomModel}
              />
            )}

            {/* 未配置的 Providers */}
            {unconfiguredProviders.length > 0 && (
              <ProviderGroup
                title={tr(
                  'page.models.section.unconfigured',
                  { count: String(unconfiguredProviders.length) },
                  '未配置 ({count})',
                )}
                titleClassName="text-gray-500 dark:text-gray-400"
                providers={unconfiguredProviders}
                expandedProvider={expandedProvider}
                modelsMap={modelsMap}
                modelsLoading={modelsLoading}
                apiKeyInputs={apiKeyInputs}
                testResults={testResults}
                refreshTime={refreshTime}
                onExpand={handleExpand}
                onApiKeyChange={handleApiKeyChange}
                onTest={handleTestConnection}
                onDeleteKey={confirmDeleteApiKey}
                onOAuthLogin={handleOAuthLogin}
                onRefreshModels={refreshModels}
                onHideProvider={handleHideProvider}
                onAddCustomModel={handleAddCustomModel}
                onUpdateCustomModel={handleUpdateCustomModel}
                onDeleteCustomModel={confirmDeleteCustomModel}
              />
            )}

            {/* 已隐藏的 Providers */}
            {hiddenProviders.length > 0 && (
              <HiddenProviderList providers={hiddenProviders} onUnhide={handleUnhideProvider} />
            )}

            {/* 高级:dsh 路由映射的逃生口,默认折叠;「pi 改回 dsh」的迁移在挂载时就做 */}
            <AgentRuntimeConfig />
          </div>
        )}
      </div>

      {/* M3: 危险删除操作确认框 */}
      <ConfirmDialog
        open={!!pendingDelete}
        title={t('page.models.confirmDeleteTitle', '确认删除')}
        message={
          pendingDelete?.type === 'apiKey'
            ? `${t('page.models.confirmDeleteApiKey', '将删除该 Provider 的 API Key，删除后需重新配置。')} (${pendingDelete.providerId})`
            : pendingDelete?.type === 'customModel'
              ? `${t('page.models.confirmDeleteModel', '将删除自定义模型，删除后需重新添加。')} (${pendingDelete.modelId})`
              : ''
        }
        variant="danger"
        onConfirm={executePendingDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  )
}
