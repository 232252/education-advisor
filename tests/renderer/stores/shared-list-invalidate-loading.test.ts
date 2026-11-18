// batch 121 — 共享列表 store invalidate 后 loading/settled 永久闩死
// invalidate 递增 _generation 清 _pending 但不重置 loading;在途请求回来
// gen 失配 finally 跳过 set({loading:false}),settled 永不置 true,
// 失效后无人再 fetch 时 UI 永久转圈。

import { describe, expect, it } from 'vitest'
import { createSharedListStore } from '../../../src/renderer/stores/lib/create-shared-list-store'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('createSharedListStore — invalidate 不闩死', () => {
  it('在途失效后旧响应落地,loading 复位 settled 置真(缺陷形态: 永久转圈)', async () => {
    const gate = deferred<{ success: boolean; data: string[] }>()
    const store = createSharedListStore<string>(() => gate.promise)
    const p = store.getState().fetchItems()
    expect(store.getState().loading).toBe(true)
    // 模拟 invalidateClassCache/invalidateStudentCache 的失效操作
    const s = store.getState()
    store.setState({ lastFetchedAt: 0, _pending: null, _generation: s._generation + 1 })
    gate.resolve({ success: true, data: ['旧数据'] })
    await p
    expect(store.getState().loading).toBe(false)
    expect(store.getState().settled).toBe(true)
  })

  it('失效后新 fetch 照常工作(回归锚)', async () => {
    const store = createSharedListStore<string>(async () => ({ success: true, data: ['新'] }))
    const s = store.getState()
    store.setState({ lastFetchedAt: 0, _pending: null, _generation: s._generation + 1 })
    const items = await store.getState().fetchItems()
    expect(items).toEqual(['新'])
    expect(store.getState().loading).toBe(false)
    expect(store.getState().settled).toBe(true)
  })

  it('正常 fetch 行为不变(回归锚)', async () => {
    const store = createSharedListStore<string>(async () => ({ success: true, data: ['a'] }))
    await store.getState().fetchItems()
    expect(store.getState().items).toEqual(['a'])
    expect(store.getState().loading).toBe(false)
  })
})