// =============================================================
// agentStore 详情竞态 — saveSoul/saveRules/refreshDetail 的迟到响应
//
// 缺陷: selectAgent 有请求令牌防 A→B 快切覆盖,但 saveAgentDoc 与
// refreshDetail 在 await 后无条件 set({selectedDetail}) —
// 保存 A 期间切到 B,A 的旧详情迟到覆盖 B 的详情(编辑器显示错数据)。
// 契约: await 后仅当 selectedAgentId 仍等于目标 id 才写入。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '../../../src/renderer/stores/agent/store'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const detailA = { id: 'A', name: 'Agent A', soul: 'soul-A' }
const detailB = { id: 'B', name: 'Agent B', soul: 'soul-B' }

beforeEach(() => {
  Object.assign(globalThis.window, {
    api: {
      agent: {
        onStatusUpdate: vi.fn(() => () => {}),
        list: vi.fn().mockResolvedValue([]),
        get: vi.fn().mockResolvedValue(null),
        getSoul: vi.fn().mockResolvedValue(''),
        setSoul: vi.fn().mockResolvedValue({ success: true }),
        getRules: vi.fn().mockResolvedValue(''),
        setRules: vi.fn().mockResolvedValue({ success: true }),
      },
      settings: { get: vi.fn().mockResolvedValue({}) },
      chat: {},
      sys: {},
    },
  })
  useAgentStore.setState({
    selectedAgentId: null,
    selectedDetail: null,
    detailLoading: false,
    liveOutput: '',
    liveToolCalls: [],
    lastExecution: null,
    lastError: null,
  })
})

afterEach(() => {
  delete (globalThis.window as { api?: unknown }).api
  vi.restoreAllMocks()
})

describe('saveSoul — 迟到响应不覆盖当前选中', () => {
  it('保存 A 期间切到 B:A 的详情迟到后不得覆盖 B', async () => {
    const api = (globalThis.window as { api: { agent: Record<string, ReturnType<typeof vi.fn>> } })
      .api.agent
    const saveGate = deferred<{ success: boolean }>()
    const staleGet = deferred<typeof detailA>()
    api.setSoul.mockReturnValueOnce(saveGate.promise)
    // 第一次 get(selectAgent B)立即返回 B;第二次 get(保存后的回读)挂起
    api.get.mockResolvedValueOnce(detailB).mockReturnValueOnce(staleGet.promise)

    const saving = useAgentStore.getState().saveSoul('A', 'new-soul')
    await useAgentStore.getState().selectAgent('B')
    expect(useAgentStore.getState().selectedDetail).toEqual(detailB)

    saveGate.resolve({ success: true })
    staleGet.resolve(detailA)
    await saving

    // 修复点: 当前选中是 B,A 的迟到详情必须被丢弃
    expect(useAgentStore.getState().selectedAgentId).toBe('B')
    expect(useAgentStore.getState().selectedDetail).toEqual(detailB)
  })

  it('保存期间未切换:详情正常刷新', async () => {
    const api = (globalThis.window as { api: { agent: Record<string, ReturnType<typeof vi.fn>> } })
      .api.agent
    const updated = { ...detailA, soul: 'new-soul' }
    api.get.mockResolvedValueOnce(updated)
    useAgentStore.setState({ selectedAgentId: 'A', selectedDetail: detailA })
    await useAgentStore.getState().saveSoul('A', 'new-soul')
    expect(useAgentStore.getState().selectedDetail).toEqual(updated)
  })
})

describe('refreshDetail — 迟到响应不覆盖当前选中', () => {
  it('刷新 A 期间切到 B:A 的迟到详情不得覆盖 B', async () => {
    const api = (globalThis.window as { api: { agent: Record<string, ReturnType<typeof vi.fn>> } })
      .api.agent
    const staleGet = deferred<typeof detailA>()
    // 第一次 get(refreshDetail A)挂起;第二次 get(selectAgent B)立即返回 B
    api.get.mockReturnValueOnce(staleGet.promise).mockResolvedValueOnce(detailB)

    useAgentStore.setState({ selectedAgentId: 'A', selectedDetail: detailA })
    const refreshing = useAgentStore.getState().refreshDetail()
    await useAgentStore.getState().selectAgent('B')
    expect(useAgentStore.getState().selectedDetail).toEqual(detailB)

    staleGet.resolve(detailA)
    await refreshing

    expect(useAgentStore.getState().selectedAgentId).toBe('B')
    expect(useAgentStore.getState().selectedDetail).toEqual(detailB)
  })

  it('刷新期间未切换:详情正常更新', async () => {
    const api = (globalThis.window as { api: { agent: Record<string, ReturnType<typeof vi.fn>> } })
      .api.agent
    const updated = { ...detailA, name: 'renamed' }
    api.get.mockResolvedValueOnce(updated)
    useAgentStore.setState({ selectedAgentId: 'A', selectedDetail: detailA })
    await useAgentStore.getState().refreshDetail()
    expect(useAgentStore.getState().selectedDetail).toEqual(updated)
  })
})