// =============================================================
// useProviderModelsCache — Provider 模型列表缓存
// 封装 modelsMap/modelsLoading/inflightRef/refreshTime 状态 +
// ensureLoaded/refresh/loadAll/clear/invalidateAndRefresh 操作,
// 消除 ModelsPage 里分散的缓存读取/失效样板。
//
// 行为对齐原 ModelsPage.tsx 的 4 处分散逻辑：
//   - ensureLoaded  ← 原 handleExpand 的模型拉取分支
//                    (缓存 + inflight 双重守卫; 成功时更新 refreshTime;
//                     失败仅 console.error, 不 toast)
//   - refresh      ← 原 handleRefreshModels
//                    (仅 inflight 守卫; 不更新 refreshTime;
//                     失败 toast.error — 保留原行为以匹配用户感知)
//   - loadAll      ← 原 loadProviders 的批量拉取分支
//                    (Promise.allSettled; 单个失败不影响其他;
//                     直接操作 inflightRef, 不走单 provider 路径)
//   - clear        ← 原 handleDeleteApiKey 的缓存清理
//                    (删除 modelsMap/refreshTime 对应 key)
//   - invalidateAndRefresh ← 原 handleAddCustomModel /
//                    handleUpdateCustomModel / handleDeleteCustomModel
//                    的内联刷新 (不检查 inflight; 不更新 refreshTime;
//                     不 toast 失败 —— 外层 handler 已 toast 业务结果)
// =============================================================

import type { ModelInfo, ProviderInfo } from '@shared/types'
import { useCallback, useRef, useState } from 'react'
import { tr } from '../../../i18n'
import { getAPI } from '../../../lib/ipc-client'
import { toast } from '../../../stores/toastStore'

export function useProviderModelsCache() {
  const [modelsMap, setModelsMap] = useState<Record<string, ModelInfo[]>>({})
  const [modelsLoading, setModelsLoading] = useState<Record<string, boolean>>({})
  const [refreshTime, setRefreshTime] = useState<Record<string, number>>({})
  // 追踪正在加载中的 provider（防止重复请求导致闪烁）
  const inflightRef = useRef<Set<string>>(new Set())
  // 按 provider 记刷新序号:并发增删/刷新时慢的旧响应不得覆盖新结果
  const reqSeqRef = useRef<Record<string, number>>({})

  // ensureLoaded/refresh 共用拉取骨架: inflight 守卫 + loading 置位 + 写缓存
  const fetchModels = useCallback(
    async (providerId: string, opts: { skipCached: boolean; force?: boolean }) => {
      if (opts.skipCached && modelsMap[providerId]) return
      if (inflightRef.current.has(providerId)) return
      inflightRef.current.add(providerId)
      const seq = (reqSeqRef.current[providerId] ?? 0) + 1
      reqSeqRef.current[providerId] = seq
      setModelsLoading((p) => ({ ...p, [providerId]: true }))
      try {
        const models = await getAPI().ai.listModels(providerId)
        // 竞态守卫:期间已有更新的刷新 → 丢弃本次晚到响应
        if (reqSeqRef.current[providerId] !== seq) return
        setModelsMap((p) => ({ ...p, [providerId]: models }))
        // refreshTime 仅首次拉取(ensureLoaded)记录;手动 refresh 不改(测试锁定语义)
        if (!opts.force) setRefreshTime((p) => ({ ...p, [providerId]: Date.now() }))
      } catch (err) {
        console.error(`[Models] Failed to load models for ${providerId}:`, err)
        if (opts.force) toast.error(tr('models.refreshFailed', { id: providerId }))
      } finally {
        inflightRef.current.delete(providerId)
        setModelsLoading((p) => ({ ...p, [providerId]: false }))
      }
    },
    [modelsMap],
  )

  // 展开 Provider / 切换默认 Provider 时调用:已有缓存或正在加载则跳过
  const ensureLoaded = useCallback(
    (providerId: string) => fetchModels(providerId, { skipCached: true }),
    [fetchModels],
  )

  // 强制刷新指定 Provider 的模型列表 (DefaultModelConfig / ProviderCard 的刷新按钮)
  // 使用 useCallback 稳定引用，避免 DefaultModelConfig.useEffect([onRefreshModels]) 无限循环
  const refresh = useCallback(
    (providerId: string) => fetchModels(providerId, { skipCached: false, force: true }),
    [fetchModels],
  )

  // 批量加载多个已配置 Provider 的模型 (loadProviders 调用)
  // 直接操作 inflightRef, Promise.allSettled 保证单个失败不影响其他
  const loadAll = useCallback(async (providers: ProviderInfo[]) => {
    const configured = providers.filter((p) => p.hasApiKey)
    if (configured.length === 0) return

    // 标记所有正在加载的 provider，防止其他 effect 重复请求
    const loadingState: Record<string, boolean> = {}
    // batch82: 每 provider 领取刷新序号 — 原 loadAll 不查 reqSeqRef,挂载在途时
    // invalidateAndRefresh 新列表先写、loadAll 旧响应后到直接覆盖致新模型消失。
    const seqByProvider: Record<string, number> = {}
    for (const p of configured) {
      loadingState[p.id] = true
      inflightRef.current.add(p.id)
      const seq = (reqSeqRef.current[p.id] ?? 0) + 1
      reqSeqRef.current[p.id] = seq
      seqByProvider[p.id] = seq
    }
    setModelsLoading((prev) => ({ ...prev, ...loadingState }))

    const results = await Promise.allSettled(
      configured.map(async (p) => ({
        id: p.id,
        models: await getAPI().ai.listModels(p.id),
      })),
    )
    // 一次性更新 modelsMap 和 modelsLoading，减少中间渲染
    setModelsMap((prev) => {
      const next = { ...prev }
      for (const r of results) {
        // batch82: 序号失配(期间已有更新的 invalidate/refresh)→ 丢弃旧响应
        if (
          r.status === 'fulfilled' &&
          reqSeqRef.current[r.value.id] === seqByProvider[r.value.id]
        ) {
          next[r.value.id] = r.value.models
        }
      }
      return next
    })
    const doneState: Record<string, boolean> = {}
    for (const p of configured) {
      doneState[p.id] = false
      inflightRef.current.delete(p.id)
    }
    setModelsLoading((prev) => ({ ...prev, ...doneState }))
  }, [])

  // 清除指定 Provider 的缓存 (删除 API Key 后调用)
  const clear = useCallback((providerId: string) => {
    setModelsMap((prev) => {
      const next = { ...prev }
      delete next[providerId]
      return next
    })
    setRefreshTime((prev) => {
      const next = { ...prev }
      delete next[providerId]
      return next
    })
  }, [])

  // 自定义模型增删改后调用:强制重新拉取 (不检查 inflight, 不更新 refreshTime, 不 toast 失败)
  // 外层 handler 已就业务结果 (success/failure) 给出 toast
  const invalidateAndRefresh = useCallback(async (providerId: string) => {
    const seq = (reqSeqRef.current[providerId] ?? 0) + 1
    reqSeqRef.current[providerId] = seq
    setModelsLoading((p) => ({ ...p, [providerId]: true }))
    try {
      const models = await getAPI().ai.listModels(providerId)
      // 竞态守卫:连续增删触发多次刷新,仅最新一次响应可写缓存
      if (reqSeqRef.current[providerId] !== seq) return
      setModelsMap((p) => ({ ...p, [providerId]: models }))
    } finally {
      if (reqSeqRef.current[providerId] === seq) {
        setModelsLoading((p) => ({ ...p, [providerId]: false }))
      }
    }
  }, [])

  // 读取指定 Provider 的模型列表 (缓存命中返回数组, 否则返回空数组)
  const getModels = useCallback((providerId: string) => modelsMap[providerId] ?? [], [modelsMap])

  return {
    modelsMap,
    modelsLoading,
    refreshTime,
    ensureLoaded,
    refresh,
    loadAll,
    clear,
    invalidateAndRefresh,
    getModels,
  }
}
