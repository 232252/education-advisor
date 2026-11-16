// =============================================================
// batch 80 — useMultiLoader 禁用态不得闩死 loading / 串台写 data
// 缺陷: enabled true→false 时 effect `if (enabled) load(...)` 不调 load,
// token 不递增、setLoading(false) 不执行 → loading 永真(违背 :18 注释
// "false 时 loading 立即为 false"),且在途 fetcher resolve 仍写 data。
// 契约: 禁用即 loading=false,迟到的在途结果不得写入。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useMultiLoader } from '../../../src/renderer/hooks/useMultiLoader'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('useMultiLoader — 禁用态', () => {
  it('enabled true→false: loading 立即 false,在途结果不写 data', async () => {
    const gate = deferred<string>()
    const fetcher = vi.fn(() => gate.promise)
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useMultiLoader<{ a: string }>({ a: fetcher }, { enabled }),
      { initialProps: { enabled: true } },
    )
    // 启用态发起加载,loading=true
    expect(result.current.loading).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)

    // 禁用 → loading 须立即 false
    rerender({ enabled: false })
    expect(result.current.loading).toBe(false)

    // 在途 fetcher 迟到 resolve → 不得写 data(已禁用)
    await act(async () => {
      gate.resolve('迟到的数据')
      await gate.promise
    })
    expect(result.current.data.a).toBeUndefined()
    expect(result.current.loading).toBe(false)
  })

  it('初始即禁用: 不发请求,loading=false(回归锚)', () => {
    const fetcher = vi.fn(() => Promise.resolve('x'))
    const { result } = renderHook(() =>
      useMultiLoader<{ a: string }>({ a: fetcher }, { enabled: false }),
    )
    expect(fetcher).not.toHaveBeenCalled()
    expect(result.current.loading).toBe(false)
  })

  it('启用态正常加载写 data(回归锚)', async () => {
    const fetcher = vi.fn(() => Promise.resolve('正常'))
    const { result } = renderHook(() => useMultiLoader<{ a: string }>({ a: fetcher }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.data.a).toBe('正常')
    expect(result.current.loading).toBe(false)
  })
})