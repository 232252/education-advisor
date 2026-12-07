// =============================================================
// useCurrentModel / useModelInfo — 模型页两张卡(当前模型、批改模型)共用的取数
// 当前模型只认 dsh 的 agent-default-model(ai.getDshRoute),没有时回落到旧设置;
// 模型信息取自目录(ai.listModels)。不新增 IPC 通道。
// =============================================================

import type { ModelInfo } from '@shared/types'
import { useEffect, useState } from 'react'
import { type ModelSelection, pickCurrentModel } from '../../../lib/current-model'
import { getAPI } from '../../../lib/ipc-client'

const NONE: ModelSelection = { provider: '', model: '' }

/** dsh 的当前模型(没有时回落到旧设置);loaded 表示初次读取已结束 */
export function useCurrentModel(): { current: ModelSelection; loaded: boolean } {
  const [state, setState] = useState<{ current: ModelSelection; loaded: boolean }>({
    current: NONE,
    loaded: false,
  })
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
  }, [])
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
