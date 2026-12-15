// =============================================================
// useModelsData — 模型管理中心数据加载与动作 handlers
// 状态与逻辑自 ModelsPage.tsx 逐字搬移,行为不变
// =============================================================

import type { ProviderInfo } from '@shared/types'
import { useCallback, useMemo, useRef, useState } from 'react'
import { useIpcQuery } from '../../../hooks/useIpcQuery'
import { tr } from '../../../i18n'
import { errText, getAPI } from '../../../lib/ipc-client'
import { arrayOrThrow, failureReason } from '../../../lib/ipc-envelope'
import { toast } from '../../../stores/toastStore'
import { countProviders, filterProviders, type ProviderFilter } from '../lib/providers-filter'
import { useProviderModelsCache } from './useProviderModelsCache'

// 稳定空数组引用,避免加载前每次渲染产生新引用
const EMPTY_PROVIDERS: ProviderInfo[] = []

/** 连接测试/删除/OAuth 的结果状态 — kind 驱动 UI 染色,key+vars 经 tr() 渲染(语言切换即时生效) */
export interface ProviderTestState {
  kind: 'info' | 'testing' | 'ok' | 'error'
  key: string
  vars?: Record<string, string | number>
}

const testState = (
  kind: ProviderTestState['kind'],
  key: string,
  vars?: Record<string, string | number>,
): ProviderTestState => ({ kind, key, vars })

export function useModelsData() {
  const {
    modelsMap,
    modelsLoading,
    refreshTime,
    ensureLoaded,
    refresh: refreshModels,
    loadAll: loadAllProviderModels,
    clear: clearProviderCache,
    invalidateAndRefresh,
  } = useProviderModelsCache()
  // 单源加载收口至 useIpcQuery(loading 仅首载置位,失败 toast;
  // onData 在 try 内 await — 级联加载模型列表抛错走失败路径,与原实现一致)
  const {
    data: providersData,
    loading,
    error: providersError,
    reload: loadProviders,
  } = useIpcQuery<ProviderInfo[]>(
    () => arrayOrThrow(getAPI().ai.listProviders(), 'ai:list-providers'),
    {
      loadingMode: 'initial',
      scope: 'Models',
      deps: [loadAllProviderModels],
      onData: (data) => loadAllProviderModels(data),
      // 失败由服务商区自己画(原因 + 重试),不用通用的 toast
      onError: (err) => console.error('[Models] load failed:', err),
    },
  )
  const providers = providersData ?? EMPTY_PROVIDERS
  // 最近一次加载失败的原因;加载开始即清空。界面据此画「没加载出来 + 重试」,不画「没有匹配的服务商」
  const providersErrorText = providersError
    ? failureReason(providersError, tr('error.unknown', {}))
    : null
  const [expandedProvider, setExpandedProvider] = useState<string | null>(null)
  const [apiKeyInputs, setApiKeyInputs] = useState<Record<string, string>>({})
  const [testResults, setTestResults] = useState<Record<string, ProviderTestState>>({})
  const [searchTerm, setSearchTerm] = useState('')
  const [filter, setFilter] = useState<ProviderFilter>('all')

  // Ref mirror of apiKeyInputs so handleTestConnection can stay stable (deps: [])
  const apiKeyInputsRef = useRef(apiKeyInputs)
  apiKeyInputsRef.current = apiKeyInputs
  const providersRef = useRef(providers)
  providersRef.current = providers

  // 展开 Provider 时加载模型列表（跳过已在加载中的 provider）
  // ensureLoaded 内部做缓存 + inflight 双重守卫
  const handleExpand = useCallback(
    async (providerId: string) => {
      if (expandedProvider === providerId) {
        setExpandedProvider(null)
        return
      }
      setExpandedProvider(providerId)
      await ensureLoaded(providerId)
    },
    [expandedProvider, ensureLoaded],
  )

  // 测试连接
  const handleTestConnection = useCallback(
    async (providerId: string) => {
      const typed = (apiKeyInputsRef.current[providerId] ?? '').trim()
      const saved = providersRef.current.some((p) => p.id === providerId && p.hasApiKey)
      // 输入框为空时，已保存的密钥留在本机保险库。主进程会用那把密钥探测。
      if (!typed && !saved) {
        setTestResults((p) => ({ ...p, [providerId]: testState('info', 'page.models.test.noKey') }))
        return
      }
      setTestResults((p) => ({
        ...p,
        [providerId]: testState('testing', 'page.models.test.testing'),
      }))
      try {
        const result = await getAPI().ai.testConnection(providerId, typed)
        if (result.success) {
          // batch110: 查保存信封 — setApiKey {success:false} 原被忽略,
          // 显示「连接成功」但 Key 未落库,下次运行撞认证错。
          if (typed) {
            const saved2 = await getAPI().ai.setApiKey(providerId, typed)
            if (!saved2.success) {
              setTestResults((p) => ({
                ...p,
                [providerId]: testState('error', 'page.models.test.keySaveFailed'),
              }))
              return
            }
          }
          setTestResults((p) => ({
            ...p,
            [providerId]: testState('ok', 'page.models.test.ok', {
              ms: result.latencyMs,
              model: result.model,
            }),
          }))
          loadProviders()
        } else {
          // 防御: provider SDK 的错误信息可能是对象, 统一转字符串避免 UI 显示 "[object Object]"
          setTestResults((p) => ({
            ...p,
            [providerId]: testState('error', 'page.models.test.fail', {
              err: typeof result.error === 'string' ? result.error : JSON.stringify(result.error),
            }),
          }))
        }
      } catch {
        setTestResults((p) => ({
          ...p,
          [providerId]: testState('error', 'page.models.test.error'),
        }))
      }
    },
    [loadProviders],
  )

  // 删除 API Key
  const handleDeleteApiKey = useCallback(
    async (providerId: string) => {
      try {
        // batch110: 查删除信封 — {success:false} 原被忽略,报「已删除」但 Key 仍在
        const res = await getAPI().ai.deleteApiKey(providerId)
        if (!res.success) {
          toast.error(tr('models.toast.keyDeleteFailed', { id: providerId }))
          return
        }
        // 清理 modelsMap 缓存（封装在 hook 内）
        clearProviderCache(providerId)
        loadProviders()
        toast.success(tr('models.toast.keyDeleted', { id: providerId }))
        setTestResults((p) => ({ ...p, [providerId]: testState('ok', 'page.models.test.deleted') }))
      } catch (err) {
        console.error(`[Models] Failed to delete API key for ${providerId}:`, err)
        toast.error(tr('models.toast.keyDeleteFailed', { id: providerId }))
      }
    },
    [loadProviders, clearProviderCache],
  )

  // OAuth 登录 — 调用主进程打开 provider 的 API Key 获取页面
  // 当前实现:引导式 API Key 获取(打开浏览器到 provider 的 key 管理页)
  // 用户手动复制 Key 后填入 API Key 输入框,点测试连接即可保存
  // 支持 OAuth 的 provider: anthropic / github-copilot / openai-codex
  const handleOAuthLogin = useCallback(async (providerId: string) => {
    try {
      setTestResults((p) => ({
        ...p,
        [providerId]: testState('info', 'page.models.test.oauthOpen'),
      }))
      const result = await getAPI().ai.oauthLogin(providerId)
      if (result.success) {
        setTestResults((p) => ({
          ...p,
          [providerId]: testState('info', 'page.models.test.oauthOpened'),
        }))
        toast.info(tr('models.toast.oauthOpened', { id: providerId }))
      } else {
        setTestResults((p) => ({
          ...p,
          [providerId]: testState('error', 'page.models.test.oauthFail', {
            err: result.error ?? '',
          }),
        }))
        toast.error(tr('models.toast.oauthFailed', { err: result.error ?? '' }))
      }
    } catch (err) {
      console.error(`[Models] OAuth login failed for ${providerId}:`, err)
      const msg = errText(err)
      setTestResults((p) => ({
        ...p,
        [providerId]: testState('error', 'page.models.test.oauthError', { err: msg }),
      }))
      toast.error(tr('models.toast.oauthError', { err: msg }))
    }
  }, [])

  // 注：刷新指定 Provider 模型列表的逻辑（原 handleRefreshModels）已封装为
  // useProviderModelsCache.refresh，通过 refreshModels 别名传给子组件 onRefreshModels。

  // 黑名单加入/移除孪生动作参数化: 读旧黑名单 → 变更 → 保存 → toast → 刷新
  const mutateBlacklist = useCallback(
    async (providerId: string, add: boolean, okText: string, failText: string) => {
      try {
        const settings = await getAPI().settings.get()
        // UI-2 修复: 可选链兜底,防止后端 settings 缺嵌套子对象时崩溃
        const blacklist = settings?.models?.providerBlacklist ?? []
        const next = add
          ? blacklist.includes(providerId)
            ? blacklist
            : [...blacklist, providerId]
          : blacklist.filter((id) => id !== providerId)
        if (next === blacklist) return
        // batch110: 查设置信封 — {success:false} 原被忽略,报「已隐藏」但未落盘
        const res = await getAPI().settings.set('models.providerBlacklist', next)
        if (!res.success) {
          toast.error(`${failText}: ${res.error ?? ''}`)
          return
        }
        toast.success(okText)
        loadProviders()
      } catch (err) {
        toast.error(`${failText}: ${err}`)
      }
    },
    [loadProviders],
  )

  // 隐藏/取消隐藏 Provider
  const handleHideProvider = useCallback(
    (providerId: string) =>
      mutateBlacklist(
        providerId,
        true,
        tr('models.hidden', { id: providerId }),
        tr('models.hideFailed', {}),
      ),
    [mutateBlacklist],
  )
  const handleUnhideProvider = useCallback(
    (providerId: string) =>
      mutateBlacklist(
        providerId,
        false,
        tr('models.unhidden', { id: providerId }),
        tr('models.unhideFailed', {}),
      ),
    [mutateBlacklist],
  )

  // 添加自定义模型到指定 Provider
  const handleAddCustomModel = useCallback(
    async (providerId: string, modelId: string) => {
      try {
        const result = await getAPI().ai.addCustomModel({ providerId, modelId, name: modelId })
        // 防呆(假成功): 主进程校验失败返回 {success:false} 而非抛错,
        // 旧实现不查信封直接 toast 成功 → 用户以为已添加。成功返回 ModelInfo(无 success 字段)。
        if ('success' in result && result.success === false) {
          toast.error(tr('models.toast.modelAddFailed', { err: result.error ?? '' }))
          return
        }
        toast.success(tr('models.toast.modelAdded', { model: modelId }))
        // 刷新该 provider 的模型列表（封装在 hook 内）
        await invalidateAndRefresh(providerId)
      } catch (err) {
        toast.error(tr('models.toast.modelAddFailed', { err: errText(err) }))
      }
    },
    [invalidateAndRefresh],
  )

  // 更新自定义模型属性
  // batch142: 返回成败供编辑表单决定开合(原 fire-and-forget,失败也无条件
  // 关闭编辑态,全部修改丢失);失败透出 result.error 指明原因。
  const handleUpdateCustomModel = useCallback(
    async (
      providerId: string,
      modelId: string,
      updates: Record<string, unknown>,
    ): Promise<boolean> => {
      try {
        const result = await getAPI().ai.updateCustomModel({
          providerId,
          modelId,
          ...updates,
        })
        if (result.success) {
          toast.success(tr('models.toast.modelUpdated', { model: modelId }))
          await invalidateAndRefresh(providerId)
          return true
        }
        toast.error(
          tr('models.toast.modelUpdateFailedDetail', {
            model: modelId,
            err: result.error ?? '',
          }),
        )
        return false
      } catch (err) {
        toast.error(tr('models.toast.modelUpdateError', { err: errText(err) }))
        return false
      }
    },
    [invalidateAndRefresh],
  )

  // 删除自定义模型
  const handleDeleteCustomModel = useCallback(
    async (providerId: string, modelId: string) => {
      try {
        const result = await getAPI().ai.deleteCustomModel(providerId, modelId)
        // 防呆(假成功): 未删到返回 {success:false} 而非抛错,旧实现直接 toast 成功。
        if (result && result.success === false) {
          toast.error(tr('models.toast.modelDeleteFailed', { err: result.error ?? '' }))
          return
        }
        toast.success(tr('models.toast.modelDeleted', { model: modelId }))
        await invalidateAndRefresh(providerId)
      } catch (err) {
        toast.error(tr('models.toast.modelDeleteFailed', { err: errText(err) }))
      }
    },
    [invalidateAndRefresh],
  )

  const handleApiKeyChange = useCallback((providerId: string, value: string) => {
    setApiKeyInputs((prev) => ({ ...prev, [providerId]: value }))
  }, [])

  // 一张列表:显示谁由筛选条 + 搜索词决定(已配置的排前面,已隐藏的只在「已隐藏」里出现)
  const listedProviders = useMemo(
    () => filterProviders(providers, searchTerm, filter),
    [providers, searchTerm, filter],
  )
  // 筛选条上的数字不看搜索词
  const filterCounts = useMemo(() => countProviders(providers), [providers])

  return {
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
  }
}
