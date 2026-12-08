// =============================================================
// 模型与对话页面 (编排层)
// 顶部「当前模型」卡(dsh 的当前模型 + 默认思考档位)→ 服务商(筛选条 + 一张列表,
// 一次只展开一张编辑卡;手机上编辑卡进全屏抽屉)→ 本地模型 → 批改作业模型
// → 折叠的「高级」(dsh 路由映射)
// 数据/动作: hooks/useModelsData.ts
// UI 块: components/CurrentModelCard / ProviderFilterBar / ProviderRow / ProviderEditor / GradingModelCard / AgentRuntimeConfig
// =============================================================

import type { ProviderInfo } from '@shared/types'
import { Fragment, useCallback, useState } from 'react'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { EmptyState } from '../../components/EmptyState'
import { PageHeader } from '../../components/PageHeader'
import { Sheet } from '../../components/Sheet'
import { CardSkeleton } from '../../components/Skeleton'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { useT } from '../../i18n'
import { btnStyle, cn, INPUT_BASE } from '../../lib/ui-utils'
import { AgentRuntimeConfig } from './components/AgentRuntimeConfig'
import { CurrentModelCard } from './components/CurrentModelCard'
import { GradingModelCard } from './components/GradingModelCard'
import { ProviderEditor } from './components/ProviderEditor'
import { ProviderFilterBar } from './components/ProviderFilterBar'
import { ProviderRow } from './components/ProviderRow'
import { useCurrentModel } from './hooks/useCurrentModel'
import { useModelsData } from './hooks/useModelsData'
import { LocalModelsSection } from './LocalModelsSection'
import { READABLE_PLACEHOLDER } from './lib/ui'

export function ModelsPage() {
  const { t } = useT()
  const compact = useCompactLayout()
  const { current } = useCurrentModel()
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
    filter,
    setFilter,
    filterCounts,
    listedProviders,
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

  /** 展开的那一家的编辑卡(桌面贴在行下面;手机上由调用处放进全屏抽屉) */
  const renderEditor = (p: ProviderInfo) => (
    <ProviderEditor
      provider={p}
      models={modelsMap[p.id] ?? []}
      modelsLoading={modelsLoading[p.id] ?? false}
      apiKeyInput={apiKeyInputs[p.id] ?? ''}
      testResult={testResults[p.id]}
      refreshTime={refreshTime[p.id] ?? 0}
      compact={compact}
      onApiKeyChange={handleApiKeyChange}
      onTest={handleTestConnection}
      onDeleteKey={confirmDeleteApiKey}
      onOAuthLogin={handleOAuthLogin}
      onRefreshModels={refreshModels}
      onHideProvider={handleHideProvider}
      onUnhideProvider={handleUnhideProvider}
      onAddCustomModel={handleAddCustomModel}
      onUpdateCustomModel={handleUpdateCustomModel}
      onDeleteCustomModel={confirmDeleteCustomModel}
    />
  )

  /** 展开的那一家(要还在列表里才谈得上展开:被搜索词 / 筛选筛掉时编辑卡不画) */
  const expanded = listedProviders.find((p) => p.id === expandedProvider) ?? null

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
              className={cn('w-full max-w-64', INPUT_BASE, READABLE_PLACEHOLDER)}
            />
            {/* 搜索框占满剩余宽度时,不挤这个按钮——否则「刷新」两个字会竖着排(12-07 真实窗口截图看到的) */}
            <button
              type="button"
              onClick={loadProviders}
              aria-label={t('common.refresh', '刷新')}
              className={cn(btnStyle('secondary'), 'shrink-0 whitespace-nowrap')}
            >
              {t('common.refresh', '刷新')}
            </button>
          </>
        }
      />
      <div className="p-6">
        {/* 当前模型:只认 dsh 的当前模型;默认思考档位与对话工具栏同一个键 */}
        <CurrentModelCard providers={providers} />

        {loading ? (
          <div className="mt-6 space-y-2">
            {Array.from({ length: 4 }).map((_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 骨架屏静态元素，不会重排序
              <CardSkeleton key={`provider-${i}`} />
            ))}
          </div>
        ) : (
          <div className="mt-6 space-y-6">
            {/* 服务商:筛选条 + 一张列表,一次只展开一家 */}
            <section aria-label={t('page.models.list.title', '服务商')}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-medium text-gray-500 dark:text-gray-400">
                  {t('page.models.list.title', '服务商')}
                </h2>
                <ProviderFilterBar counts={filterCounts} filter={filter} onChange={setFilter} />
              </div>
              {listedProviders.length === 0 ? (
                <EmptyState
                  icon="🔍"
                  title={t('page.models.list.empty', '没有匹配的服务商')}
                  className="rounded-xl border border-gray-200 dark:border-white/[0.06]"
                  action={
                    (searchTerm || filter !== 'all') && (
                      <button
                        type="button"
                        className={btnStyle('secondary')}
                        onClick={() => {
                          setSearchTerm('')
                          setFilter('all')
                        }}
                      >
                        {t('page.models.list.clearSearch', '清空搜索与筛选')}
                      </button>
                    )
                  }
                />
              ) : (
                <>
                  <div className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-gray-50 dark:divide-white/[0.06] dark:border-white/[0.06] dark:bg-surface-elevated">
                    {listedProviders.map((p) => (
                      <Fragment key={p.id}>
                        <ProviderRow
                          provider={p}
                          expanded={expandedProvider === p.id}
                          isCurrentProvider={current.provider === p.id}
                          onExpand={handleExpand}
                        />
                        {/* 桌面:编辑卡贴在这一行下面 */}
                        {!compact && expandedProvider === p.id && renderEditor(p)}
                      </Fragment>
                    ))}
                  </div>
                  {/* 手机:编辑卡进全屏抽屉(ADR 0015),表格在这里改成堆叠的卡片。
                      抽屉放在列表外面——列表的 divide-y 会给它画一条分隔线 */}
                  {compact && expanded && (
                    <Sheet
                      open
                      title={expanded.name}
                      onClose={() => handleExpand(expanded.id)}
                      testId="provider-editor-sheet"
                    >
                      {renderEditor(expanded)}
                    </Sheet>
                  )}
                </>
              )}
            </section>

            <LocalModelsSection />

            {/* AI 批改作业的模型(视觉过滤);不单独选就跟随当前模型 */}
            <GradingModelCard
              providers={providers}
              modelsMap={modelsMap}
              modelsLoading={modelsLoading}
              onRefreshModels={refreshModels}
            />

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
