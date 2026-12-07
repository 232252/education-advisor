// =============================================================
// useCompactLayout — 紧凑布局的判据 (ADR 0015)
// 覆盖: 没有 matchMedia 的环境按桌面处理、窄于 768px 为真、
//       跨过断点 (旋转、拖窗口) 时订阅者自动更新、退订后不再通知
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeList {
  matches: boolean
  addEventListener: (type: string, fn: () => void) => void
  removeEventListener: (type: string, fn: () => void) => void
}

function installMatchMedia(initial: boolean): {
  queries: string[]
  set: (matches: boolean) => void
} {
  const listeners = new Set<() => void>()
  const list: FakeList = {
    matches: initial,
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
  }
  const queries: string[] = []
  vi.stubGlobal('matchMedia', (query: string) => {
    queries.push(query)
    return list
  })
  return {
    queries,
    set: (matches) => {
      list.matches = matches
      for (const fn of listeners) fn()
    },
  }
}

/** 模块把 MediaQueryList 缓存在模块级: 每个用例重新加载一份 */
async function loadModule() {
  vi.resetModules()
  return import('../../../src/renderer/hooks/useCompactLayout')
}

describe('useCompactLayout', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', undefined)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('没有 matchMedia (jsdom、旧内核) 时按桌面布局, 不抛错', async () => {
    const mod = await loadModule()
    expect(mod.isCompactViewport()).toBe(false)
    const { result } = renderHook(() => mod.useCompactLayout())
    expect(result.current).toBe(false)
  })

  it('视口窄于 768px 为真; 判据与样式、探针用的是同一条查询', async () => {
    const media = installMatchMedia(true)
    const mod = await loadModule()
    const { result } = renderHook(() => mod.useCompactLayout())
    expect(result.current).toBe(true)
    expect(media.queries[0]).toBe('(max-width: 767px)')
    expect(mod.COMPACT_MEDIA_QUERY).toBe('(max-width: 767px)')
  })

  it('跨过断点时自动更新 (旋转、拖窗口)', async () => {
    const media = installMatchMedia(false)
    const mod = await loadModule()
    const { result } = renderHook(() => mod.useCompactLayout())
    expect(result.current).toBe(false)
    act(() => media.set(true))
    expect(result.current).toBe(true)
    act(() => media.set(false))
    expect(result.current).toBe(false)
  })

  it('退订后不再通知; 多个订阅者共用同一条查询', async () => {
    const media = installMatchMedia(false)
    const mod = await loadModule()
    const first = renderHook(() => mod.useCompactLayout())
    const second = renderHook(() => mod.useCompactLayout())
    expect(media.queries).toHaveLength(1)
    first.unmount()
    act(() => media.set(true))
    expect(second.result.current).toBe(true)
  })

  it('startViewportMarker 给 <html> 打标记并跟着断点走', async () => {
    const media = installMatchMedia(false)
    const mod = await loadModule()
    mod.startViewportMarker()
    expect(document.documentElement.dataset.viewport).toBe('regular')
    act(() => media.set(true))
    expect(document.documentElement.dataset.viewport).toBe('compact')
    delete document.documentElement.dataset.viewport
  })
})
