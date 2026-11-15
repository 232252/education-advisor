// =============================================================
// batch 27 — 共享列表 store 失效与在途请求竞态
// invalidate 只重置 lastFetchedAt 不清 _pending:写后失效时若初始
// fetch 仍在途,下一处非强制 fetchItems 命中 _pending 复用写前旧请求
// → 返回旧归属且 lastFetchedAt 刷新,旧数据再"新鲜"3s。
// 契约: invalidate 后非强制 fetch 必须发起新请求,不复用旧在途。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeStudent } from '../__fixtures__/make'
import {
  invalidateStudentCache,
  resetStudentStoreForTest,
  useStudentStore,
} from '../../../src/renderer/stores/student/store'
import {
  invalidateClassCache,
  resetClassStoreForTest,
  useClassStore,
} from '../../../src/renderer/stores/class/store'

const apiMocks = vi.hoisted(() => ({
  listStudents: vi.fn(),
  invalidateCache: vi.fn(),
  classList: vi.fn(),
}))

beforeEach(() => {
  vi.clearAllMocks()
  ;(window as unknown as { api: unknown }).api = {
    eaa: { listStudents: apiMocks.listStudents, invalidateCache: apiMocks.invalidateCache },
    class: { list: apiMocks.classList },
  }
  resetStudentStoreForTest()
  resetClassStoreForTest()
})

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('invalidateStudentCache — 在途请求不得复用', () => {
  it('初始 fetch 在途时失效 → 下次非强制 fetch 发新请求拿新数据', async () => {
    const oldStudents = [makeStudent({ name: '张三', class_id: 'c1' })]
    const newStudents = [makeStudent({ name: '张三', class_id: 'c2' })]
    const slow = deferred<{ success: boolean; data: { students: typeof oldStudents } }>()
    apiMocks.listStudents
      .mockImplementationOnce(() => slow.promise)
      .mockImplementationOnce(async () => ({ success: true, data: { students: newStudents } }))

    // 学生页初始拉取(在途,模拟 EAA spawn 慢)
    const inflight = useStudentStore.getState().fetchItems()
    expect(apiMocks.listStudents).toHaveBeenCalledTimes(1)

    // 班级页调班成功 → 失效缓存
    invalidateStudentCache()

    // 下一处非强制 fetch(如班级人数统计)必须发新请求
    const fresh = useStudentStore.getState().fetchItems()
    expect(apiMocks.listStudents).toHaveBeenCalledTimes(2)

    // 新请求先回:拿到转班后的归属
    const freshItems = await fresh
    expect(freshItems.map((s) => s.class_id)).toEqual(['c2'])

    // 旧的在途请求晚回:不得覆盖新数据,也不得把 TTL 刷回旧数据
    slow.resolve({ success: true, data: { students: oldStudents } })
    await inflight
    expect(useStudentStore.getState().items.map((s) => s.class_id)).toEqual(['c2'])

    // TTL 内再次非强制 fetch 仍是新数据
    const cached = await useStudentStore.getState().fetchItems()
    expect(cached.map((s) => s.class_id)).toEqual(['c2'])
    expect(apiMocks.listStudents).toHaveBeenCalledTimes(2)
  })
})

describe('invalidateClassCache — 在途请求不得复用', () => {
  it('初始 fetch 在途时失效 → 下次非强制 fetch 发新请求', async () => {
    const slow = deferred<{ success: boolean; data: Array<{ id: string }> }>()
    apiMocks.classList
      .mockImplementationOnce(() => slow.promise)
      .mockImplementationOnce(async () => ({ success: true, data: [{ id: 'new-class' }] }))

    const inflight = useClassStore.getState().fetchItems()
    invalidateClassCache()
    const fresh = useClassStore.getState().fetchItems()
    expect(apiMocks.classList).toHaveBeenCalledTimes(2)

    expect((await fresh).map((c) => c.id)).toEqual(['new-class'])
    slow.resolve({ success: true, data: [{ id: 'old-class' }] })
    await inflight
    expect(useClassStore.getState().items.map((c) => c.id)).toEqual(['new-class'])
  })
})