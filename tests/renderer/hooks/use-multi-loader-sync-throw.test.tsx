// batch 116 — useMultiLoader fetcher 同步抛错未捕获
// fn().then(...) 无 try/catch,同步 throw 穿透 load→useEffect,
// pendingCount 永不减 loading 永真,其余 key 结果也被吞。

import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useMultiLoader } from '../../../src/renderer/hooks/useMultiLoader'

describe('useMultiLoader — 同步抛错', () => {
  it('一个 fetcher 同步 throw 不闩死 loading,其余 key 正常(缺陷形态: 永挂)', async () => {
    const fetchers = {
      bad: () => {
        throw new Error('sync boom')
      },
      good: async () => 'ok',
    }
    const { result } = renderHook(() => useMultiLoader(fetchers, {}))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.errors.bad?.message).toBe('sync boom')
    expect(result.current.data.good).toBe('ok')
  })

  it('全部同步 throw 也收敛 loading', async () => {
    const fetchers = {
      a: () => {
        throw new Error('a')
      },
      b: () => {
        throw new Error('b')
      },
    }
    const { result } = renderHook(() => useMultiLoader(fetchers, {}))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.errors.a).toBeDefined()
    expect(result.current.errors.b).toBeDefined()
  })

  it('正常异步 fetcher 行为不变(回归锚)', async () => {
    const fetchers = { x: async () => 1, y: async () => 2 }
    const { result } = renderHook(() => useMultiLoader(fetchers, {}))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.data.x).toBe(1)
    expect(result.current.data.y).toBe(2)
  })
})