// =============================================================
// 模型与对话页面 (编排层)
// 顶部「当前模型」卡(dsh 的当前模型 + 默认思考档位)→ 批改作业模型 → 服务商(筛选条 + 一张列表,
// 一次只展开一张编辑卡;手机上编辑卡进全屏抽屉;没配密钥的默认折起)→ 本地模型
// → 折叠的「高级」(dsh 路由映射)
// 常用的设置都排在长列表上面;只有服务商区等它自己的加载,别的不等——
// 列表加载卡住时整页不能只剩「当前模型」卡和几个灰块(2026-12-08)。
// 服务商区三种状态分开画(2026-12-15): 加载中(骨架) / 没加载出来(原因 + 重试) / 正常。
// 首次启动时清单要等运行组件解压完,没加载出来不能画成「没有匹配的服务商」。
// 「服务商」旁有「添加服务商」(还有没配置的时):点了切到「未配置」页签——以前唯一的入口
// 是折叠行,新用户找不到「添加厂商的地方」。
// 数据/动作: hooks/useModelsData.ts
// UI 块: components/CurrentModelCard / GradingModelCard / ProviderFilterBar / ProviderRow /
//        ProviderFoldRow / ProviderEditor / AgentRuntimeConfig
// =============================================================

import type { ProviderInfo } from '@shared/types'
import { Fragment, useCallback, useMemo, useRef, useState } from 'react'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { EmptyState } from '../../components/EmptyState'
import { PageHeader } from '../../components/PageHeader'
import { Sheet } from '../../components/Sheet'
import { CardSkeleton } from '../../components/Skeleton'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { tr, useT } from '../../i18n'
import { btnStyle, cn, INPUT_BASE } from '../../lib/ui-utils'
import { AgentRuntimeConfig } from './components/AgentRuntimeConfig'
import { CurrentModelCard } from './components/CurrentModelCard'
import { GradingModelCard } from './components/GradingModelCard'
import { ProviderEditor } from './components/ProviderEditor'
import { ProviderFilterBar } from './components/ProviderFilterBar'
import { ProviderFoldRow } from './components/ProviderFoldRow'
import { ProviderRow } from './components/ProviderRow'
import { useCurrentModel } from './hooks/useCurrentModel'
import { useModelsData } from './hooks/useModelsData'
import { SLOW_LOAD_MS, useSlowLoading } from './hooks/useSlowLoading'
import { LocalModelsSection } from './LocalModelsSection'
import { splitUnconfigured } from './lib/providers-filter'
import { READABLE_PLACEHOLDER } from './lib/ui'

export function ModelsPage() {
  const { t } = useT()
  const compact = useCompactLayout()
  const { current } = useCurrentModel()
  const {
    providers,
    loading,
    providersErrorText,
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

  const renderRow = (p: ProviderInfo) => (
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
  )

  /** 展开的那一家(要还在列表里才谈得上展开:被搜索词 / 筛选筛掉时编辑卡不画) */
  const expanded = listedProviders.find((p) => p.id === expandedProvider) ?? null

  // 服务商列表加载太久:骨架上方给一句提示和「重试」(IPC 没有逐次超时,挂住了就是无限等)
  const slow = useSlowLoading(loading)

  /** 「全部」里默认把没配密钥的折在折叠行后面;搜索时、别的页签下不折 */
  const [unconfiguredOpen, setUnconfiguredOpen] = useState(false)
  const foldInfo = useMemo(
    () =>
      filter === 'all' && searchTerm.trim() === '' ? splitUnconfigured(listedProviders) : null,
    [filter, searchTerm, listedProviders],
  )
  const foldCount = foldInfo?.folded.length ?? 0
  // 展开着的那一家落在折起的部分里:列表不折、折叠行也不画(不替用户收起编辑卡)
  const editingFolded = foldInfo?.folded.some((p) => p.id === expandedProvider) ?? false
  const foldable = foldCount > 0 && !editingFolded
  const folded = foldable && !unconfiguredOpen
  const toggleFold = useCallback(() => setUnconfiguredOpen((open) => !open), [])

  /** 清单没加载出来(运行组件没解压完 / 模型目录读不出来):原因 + 重试 */
  const renderLoadFailed = () => (
    <div
      role="alert"
      data-testid="providers-load-failed"
      className={cn(
        'flex flex-wrap items-center gap-3 rounded-xl border border-amber-300 bg-amber-500/20 px-4 py-3 text-sm text-amber-800 dark:border-amber-400/30 dark:text-amber-300',
      )}
    >
      <span className="min-w-0 flex-1 break-words">
        {tr(
          'page.models.list.loadFailed',
          { reason: providersErrorText ?? '' },
          '服务商清单没加载出来：{reason}',
        )}
      </span>
      <button
        type="button"
        onClick={loadProviders}
        className={cn(btnStyle('secondary'), 'shrink-0 whitespace-nowrap', compact && 'min-h-10')}
      >
        {t('common.retry', '重试')}
      </button>
    </div>
  )

  /** 还有没配置、没隐藏的服务商,「添加服务商」才有地方可去 */
  const canAddProvider = providers.some((p) => !p.hasApiKey && !p.hidden)
  // 一家都没配置(全新安装):给一句怎么配的提示;配过一家之后就不再啰嗦
  const firstRun = providers.length > 0 && !providers.some((p) => p.hasApiKey)
  const searchRef = useRef<HTMLInputElement | null>(null)
  /** 「添加服务商」= 切到「未配置」页签(这个页签下不折)、清空搜索词、聚焦搜索框 */
  const handleAddProvider = useCallback(() => {
    setSearchTerm('')
    setFilter('unconfigured')
    searchRef.current?.focus()
  }, [setSearchTerm, setFilter])

  return (
    <div className="h-full overflow-y-auto animate-fade-in">
      <PageHeader
        title={t('page.models.title')}
        size="md"
        actions={
          <>
            <input
              ref={searchRef}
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
        <div className="space-y-6">
          {/* 当前模型:只认 dsh 的当前模型;默认思考档位与对话工具栏同一个键 */}
          <div data-section="current">
            <CurrentModelCard providers={providers} />
          </div>

          {/* AI 批改作业(改卷)的模型(视觉过滤);不单独选就跟随当前模型。
              教师最常改的两块设置排在服务商列表上面;它不等列表加载完 */}
          <section
            data-section="grading"
            id="grading-model"
            aria-label={t('page.grading.model.title', '批改作业模型（AI 改卷）')}
          >
            <GradingModelCard
              providers={providers}
              modelsMap={modelsMap}
              modelsLoading={modelsLoading}
              providersLoading={loading}
              onRefreshModels={refreshModels}
            />
          </section>

          {/* 服务商:筛选条 + 一张列表,一次只展开一家 */}
          <section data-section="providers" aria-label={t('page.models.list.title', '服务商')}>
            {loading ? (
              <div className="space-y-2">
                {slow && (
                  <div
                    role="status"
                    className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-300 bg-amber-500/20 px-4 py-3 text-sm text-amber-800 dark:border-amber-400/30 dark:text-amber-300"
                  >
                    <span>
                      {tr('page.models.list.slow', {
                        seconds: SLOW_LOAD_MS / 1000,
                      })}
                    </span>
                    <button
                      type="button"
                      onClick={loadProviders}
                      className={cn(btnStyle('secondary'), 'whitespace-nowrap')}
                    >
                      {t('common.retry', '重试')}
                    </button>
                  </div>
                )}
                {Array.from({ length: 4 }).map((_, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 骨架屏静态元素，不会重排序
                  <CardSkeleton key={`provider-${i}`} />
                ))}
              </div>
            ) : providersErrorText && providers.length === 0 ? (
              /* 清单没加载出来:写明原因 + 重试。以前这里画的是「没有匹配的服务商」,
                 和「真的没有」长得一模一样(2026-12-15 真机:解压完成前进模型页) */
              <div>
                <h2 className="mb-3 text-sm font-medium text-gray-500 dark:text-gray-400">
                  {t('page.models.list.title', '服务商')}
                </h2>
                {renderLoadFailed()}
              </div>
            ) : (
              <>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-medium text-gray-500 dark:text-gray-400">
                      {t('page.models.list.title', '服务商')}
                    </h2>
                    {canAddProvider && (
                      <button
                        type="button"
                        onClick={handleAddProvider}
                        data-testid="add-provider"
                        className={cn(
                          btnStyle('secondary'),
                          'text-xs whitespace-nowrap',
                          compact && 'min-h-10',
                        )}
                      >
                        {t('page.models.list.addProvider', '添加服务商')}
                      </button>
                    )}
                  </div>
                  <ProviderFilterBar counts={filterCounts} filter={filter} onChange={setFilter} />
                </div>
                {/* 刷新失败但手里的清单还在:原因写在清单上方 */}
                {providersErrorText && <div className="mb-3">{renderLoadFailed()}</div>}
                {firstRun && (
                  <p className="mb-3 text-sm text-gray-500 dark:text-gray-400">
                    {t(
                      'page.models.list.firstRunHint',
                      '还没有配置服务商。点「添加服务商」选一家，填上 API Key，再点「测试连接」保存。',
                    )}
                  </p>
                )}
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
                      {/* 折着:已配置的行 + 折叠行;点开:折叠行留在原处当这一组的头,后面跟着没配密钥的 */}
                      {(foldInfo ? foldInfo.shown : listedProviders).map(renderRow)}
                      {foldable && (
                        <ProviderFoldRow
                          count={foldCount}
                          open={!folded}
                          compact={compact}
                          onToggle={toggleFold}
                        />
                      )}
                      {foldInfo && !folded ? foldInfo.folded.map(renderRow) : null}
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
              </>
            )}
          </section>

          <div data-section="local">
            <LocalModelsSection />
          </div>

          {/* 高级:dsh 路由映射的逃生口,默认折叠;「pi 改回 dsh」的迁移在挂载时就做 */}
          <div data-section="advanced">
            <AgentRuntimeConfig />
          </div>
        </div>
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
