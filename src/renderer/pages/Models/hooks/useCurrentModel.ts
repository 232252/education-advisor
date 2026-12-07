// =============================================================
// useCurrentModel / useModelInfo / selectCurrentModel
// 模型页里凡是读写「当前模型」的地方(当前模型卡、批改模型卡、服务商的模型表)共用的取数与写入。
// 当前模型只认 dsh 的 agent-default-model(ai.getDshRoute),没有时回落到旧设置;
// 模型信息取自目录(ai.listModels)。不新增 IPC 通道。
// =============================================================

import type { ModelInfo } from '@shared/types'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { type ModelSelection, pickCurrentModel } from '../../../lib/current-model'
import { getAPI } from '../../../lib/ipc-client'
import { useChatStore } from '../../../stores/chat/store'

const NONE: ModelSelection = { provider: '', model: '' }

/** 当前模型被换过的次数:换了之后,所有读当前模型的地方重新读一遍 */
let currentModelRevision = 0
const revisionListeners = new Set<() => void>()

function notifyCurrentModelChanged(): void {
  currentModelRevision += 1
  for (const listener of revisionListeners) listener()
}

function subscribeCurrentModel(listener: () => void): () => void {
  revisionListeners.add(listener)
  return () => {
    revisionListeners.delete(listener)
  }
}

/**
 * 把一个模型设成当前模型:写 dsh 的 agent-default-model,成功后同步进对话的店,
 * 并通知所有读当前模型的地方重新读。
 */
export async function selectCurrentModel(
  providerId: string,
  modelId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const result = (await getAPI().ai.selectDshRoute({
      provider: providerId,
      model: modelId,
    })) as { success?: boolean; error?: string }
    // batch110 同型:主进程把失败折成 {success:false} 信封,不抛错——不查就会显示「已保存」
    if (result.success === false) return { ok: false, error: result.error ?? '' }
  } catch (err) {
    return { ok: false, error: String(err) }
  }
  // 回到对话页就是新模型
  useChatStore.getState().setModel(providerId, modelId)
  notifyCurrentModelChanged()
  return { ok: true }
}

/** dsh 的当前模型(没有时回落到旧设置);loaded 表示初次读取已结束。换过当前模型会重新读。 */
export function useCurrentModel(): { current: ModelSelection; loaded: boolean } {
  const [state, setState] = useState<{ current: ModelSelection; loaded: boolean }>({
    current: NONE,
    loaded: false,
  })
  const revision = useSyncExternalStore(
    subscribeCurrentModel,
    () => currentModelRevision,
    () => 0,
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision 是触发器——当前模型换过就重读
  useEffect(() => {
    let cancelled = false
    const readRoute = async () => {
      try {
        return await getAPI().ai.getDshRoute()
      } catch (err) {
        console.warn('[useCurrentModel] getDshRoute failed, falling back to settings:', err)
        return null
      }
    }
    void (async () => {
      try {
        const [route, settings] = await Promise.all([readRoute(), getAPI().settings.get()])
        if (!cancelled) {
          setState({ current: pickCurrentModel(route, settings?.models), loaded: true })
        }
      } catch (err) {
        console.error('[useCurrentModel] Failed to load current model:', err)
        if (!cancelled) setState((prev) => ({ ...prev, loaded: true }))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [revision])
  return state
}

/**
 * 目录里这个模型的信息。ready 为 false 表示还在读(或没有可读的模型);
 * ready 而 info 为 undefined 表示目录里没有它(自定义模型)。
 * 每个模型只拉一次,读过的不重复请求。
 */
export function useModelInfo(selection: ModelSelection): {
  info: ModelInfo | undefined
  ready: boolean
} {
  const { provider, model } = selection
  const key = provider && model ? `${provider}/${model}` : ''
  const [lookups, setLookups] = useState<Record<string, ModelInfo | null>>({})
  useEffect(() => {
    if (!key || key in lookups) return
    let cancelled = false
    getAPI()
      .ai.listModels(provider)
      .then((models) => {
        if (cancelled) return
        setLookups((prev) => ({
          ...prev,
          [key]: models.find((m) => m.id === model) ?? null,
        }))
      })
      .catch((err) => {
        console.warn(`[useModelInfo] Failed to load models for ${provider}:`, err)
        if (!cancelled) setLookups((prev) => ({ ...prev, [key]: null }))
      })
    return () => {
      cancelled = true
    }
  }, [key, provider, model, lookups])
  if (!key) return { info: undefined, ready: false }
  return { info: lookups[key] ?? undefined, ready: key in lookups }
}
