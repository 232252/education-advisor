// batch 140 — createSharedListStore 同步 throw 后 _pending 永久闩死
// IIFE 内 await fetcher() 若 fetcher 同步 throw,catch/finally 同步执行完
// (_pending:null),随后外层 set({_pending:p}) 把已落定 promise 写回。
// lastFetchedAt=0 → 后续非强制 fetch 命中 return _pending 永不重发。
// useMultiLoader batch116 已修同型,此处漏网。

import { describe, expect, it, vi } from 'vitest'
import { createSharedListStore } from '../../../src/renderer/stores/lib/create-shared-list-store'

describe('createSharedListStore — 同步 throw 不闩死', () => {
  it('首次同步 throw 后二次 fetch 仍发起(缺陷形态: _pending 闩死永不重发)', async () => {
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('sync boom')
      })
      .mockImplementationOnce(async () => ({ success: true, data: ['ok'] }))
    const store = createSharedListStore<string>(fetcher)
    // 首次同步 throw — IIFE 同步落定,finally 置 _pending:null,
    // 但外层 set({_pending:p}) 随后把已落定 promise 写回
    await store.getState().fetchItems()
    expect(fetcher).toHaveBeenCalledTimes(1)
    // 二次非强制 fetch — 应重新发起而非命中闩死的 _pending
    const items = await store.getState().fetchItems()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(items).toEqual(['ok'])
  })

  it('异步 reject 后二次 fetch 照常(回归锚)', async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('async boom'))
      .mockResolvedValueOnce({ success: true, data: ['ok'] })
    const store = createSharedListStore<string>(fetcher)
    await store.getState().fetchItems()
    const items = await store.getState().fetchItems()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(items).toEqual(['ok'])
  })

  it('成功后新鲜期内复用(回归锚)', async () => {
    const fetcher = vi.fn().mockResolvedValue({ success: true, data: ['ok'] })
    const store = createSharedListStore<string>(fetcher)
    await store.getState().fetchItems()
    await store.getState().fetchItems()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})