// batch 124 — 共享列表 store 被作废请求落地误关新代 loading
// batch121 失配分支无条件 set({loading:false});失效后新代 B 仍在途时,
// 旧代 A 晚到落地把 B 的 loading:true 打回 false,UI 提前停转圈展示旧数据。
// 修复: 失配分支仅在无新代在途(_pending===null)时复位。

import { describe, expect, it } from 'vitest'
import { createSharedListStore } from '../../../src/renderer/stores/lib/create-shared-list-store'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('createSharedListStore — 双代并发', () => {
  it('旧代晚到不得关掉新代 loading(缺陷形态: 提前停转圈)', async () => {
    const gateA = deferred<{ success: boolean; data: string[] }>()
    const gateB = deferred<{ success: boolean; data: string[] }>()
    let call = 0
    const store = createSharedListStore<string>(() => (++call === 1 ? gateA.promise : gateB.promise))
    const pA = store.getState().fetchItems()
    // invalidate 后新代 B 发起
    const s = store.getState()
    store.setState({ lastFetchedAt: 0, _pending: null, _generation: s._generation + 1 })
    const pB = store.getState().fetchItems()
    expect(store.getState().loading).toBe(true)
    // 旧代 A 晚到落地
    gateA.resolve({ success: true, data: ['旧'] })
    await pA
    expect(store.getState().loading).toBe(true) // B 仍在途
    gateB.resolve({ success: true, data: ['新'] })
    await pB
    expect(store.getState().loading).toBe(false)
    expect(store.getState().items).toEqual(['新'])
  })

  it('失效后无人再 fetch 仍复位(回归锚 batch121)', async () => {
    const gate = deferred<{ success: boolean; data: string[] }>()
    const store = createSharedListStore<string>(() => gate.promise)
    const p = store.getState().fetchItems()
    const s = store.getState()
    store.setState({ lastFetchedAt: 0, _pending: null, _generation: s._generation + 1 })
    gate.resolve({ success: true, data: ['旧'] })
    await p
    expect(store.getState().loading).toBe(false)
    expect(store.getState().settled).toBe(true)
  })
})