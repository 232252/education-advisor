// =============================================================
// batch 142 — useGradingData 全部 IPC 无 try/catch(WebUI 断连闩死)
// 缺陷: web-bridge 断连时 invoke 立即 reject;loadTasks reject →
// setLoading(false) 永不执行骨架屏永挂;runMutation/runGrading 等
// reject → busy 永真整页按钮禁用,且无任何错误提示(unhandled rejection)。
// 契约: reject 须落 errorMsg 并复位 loading/busy,返回 false 不抛。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listTasks: vi.fn(),
  getTask: vi.fn(),
  createTask: vi.fn(),
  run: vi.fn(),
  saveReview: vi.fn(),
  publish: vi.fn(),
  abort: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  errText: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  getAPI: () => ({
    grading: {
      listTasks: mocks.listTasks,
      getTask: mocks.getTask,
      createTask: mocks.createTask,
      run: mocks.run,
      saveReview: mocks.saveReview,
      publish: mocks.publish,
      abort: mocks.abort,
    },
  }),
}))
vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (_k: string, def?: string) => def ?? _k }),
  tr: (k: string, _v: unknown, def?: string) => def ?? k,
}))

import { useGradingData } from '../../../../src/renderer/pages/Grading/hooks/useGradingData'

async function flush(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listTasks.mockResolvedValue({ success: true, data: [] })
  mocks.getTask.mockResolvedValue({ success: true, data: null })
})

describe('useGradingData — IPC reject 不闩死', () => {
  it('初始加载 reject: loading 复位 + errorMsg 有值', async () => {
    mocks.listTasks.mockRejectedValue(new Error('WebUI connection closed'))
    const { result } = renderHook(() => useGradingData())
    await flush()
    expect(result.current.loading).toBe(false)
    expect(result.current.errorMsg).toBeTruthy()
  })

  it('mutation reject: busy 复位 + errorMsg + 返回 false 不抛', async () => {
    mocks.createTask.mockRejectedValue(new Error('WebUI connection closed'))
    const { result } = renderHook(() => useGradingData())
    await flush()
    let ok: boolean | undefined
    await act(async () => {
      ok = await result.current.createTask({
        name: 'x',
        semester: 's',
        rubric: [],
      })
    })
    expect(ok).toBe(false)
    expect(result.current.busy).toBe(false)
    expect(result.current.errorMsg).toBeTruthy()
  })

  it('runGrading reject: busy 复位 + 返回 false', async () => {
    mocks.run.mockRejectedValue(new Error('WebUI connection closed'))
    const { result } = renderHook(() => useGradingData())
    await flush()
    let ok: boolean | undefined
    await act(async () => {
      ok = await result.current.runGrading('t1')
    })
    expect(ok).toBe(false)
    expect(result.current.busy).toBe(false)
    expect(result.current.errorMsg).toBeTruthy()
  })

  it('saveReview reject: busy 复位 + 返回 false', async () => {
    mocks.saveReview.mockRejectedValue(new Error('WebUI connection closed'))
    const { result } = renderHook(() => useGradingData())
    await flush()
    let ok: boolean | undefined
    await act(async () => {
      ok = await result.current.saveReview('t1', 'p1', { questions: [] } as never)
    })
    expect(ok).toBe(false)
    expect(result.current.busy).toBe(false)
  })

  it('abort reject: 返回 false 不抛', async () => {
    mocks.abort.mockRejectedValue(new Error('WebUI connection closed'))
    const { result } = renderHook(() => useGradingData())
    await flush()
    let ok: boolean | undefined
    await act(async () => {
      ok = await result.current.abortGrading('t1')
    })
    expect(ok).toBe(false)
    expect(result.current.errorMsg).toBeTruthy()
  })

  it('信封失败路径行为不变(回归锚)', async () => {
    mocks.createTask.mockResolvedValue({ success: false, error: 'bad rubric' })
    const { result } = renderHook(() => useGradingData())
    await flush()
    let ok: boolean | undefined
    await act(async () => {
      ok = await result.current.createTask({ name: 'x', semester: 's', rubric: [] })
    })
    expect(ok).toBe(false)
    expect(result.current.busy).toBe(false)
    expect(result.current.errorMsg).toBe('bad rubric')
  })
})