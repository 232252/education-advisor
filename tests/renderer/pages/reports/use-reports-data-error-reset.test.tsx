// =============================================================
// batch 257 — 报告中心的错误条要能消失
//
// 缺陷形态:useReportsData 的 error 只在加载失败 / 生成失败时 setError,成功路径从不清 ——
// 教师点「立即生成」失败一次,错误条就一直挂着:再点一次成功了它还在,列表刷新成功也还在,
// 看起来像「现在仍然失败」。
// 契约:
//   - 列表加载成功 → 清掉上一次的加载错误;
//   - 「立即生成」开始时先清旧错(进行中不挂着上一次的失败),成功后不再有错;
//   - 失败时的错误照旧留着(不清错来掩盖失败)。
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearWindowApi, setWindowApi } from '../../helpers/window-api'

const listMock = vi.fn()
const readMock = vi.fn()
const runManualMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  setWindowApi({
    reports: { list: listMock, read: readMock },
    agent: { runManual: runManualMock },
  })
  listMock.mockResolvedValue({ success: true, entries: [] })
  readMock.mockResolvedValue({ success: true, content: '' })
  runManualMock.mockResolvedValue({ success: true })
})
afterEach(() => {
  clearWindowApi()
  vi.useRealTimers()
})

import { useReportsData } from '../../../../src/renderer/pages/Reports/hooks/useReportsData'

describe('useReportsData — 错误条能消失', () => {
  it('列表加载失败后刷新成功 → error 清空', async () => {
    listMock.mockResolvedValueOnce({ success: false, error: 'reports dir missing' })
    const { result } = renderHook(() => useReportsData())
    await waitFor(() => expect(result.current.error).toContain('reports dir missing'))

    listMock.mockResolvedValue({ success: true, entries: [] })
    await act(async () => {
      await result.current.fetchList()
    })
    expect(result.current.error).toBeNull()
  })

  it('生成失败一次 → 再点一次成功:error 清空', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    runManualMock.mockResolvedValueOnce({ success: false, message: 'agent 不存在' })
    const { result } = renderHook(() => useReportsData())
    await act(async () => {
      await result.current.generateNow()
    })
    expect(result.current.error).toContain('agent 不存在')

    runManualMock.mockResolvedValue({ success: true })
    await act(async () => {
      await result.current.generateNow()
    })
    expect(result.current.error).toBeNull()
    expect(result.current.generating).toBe(false)
  })

  it('生成失败后 5 秒那次自动刷新成功:不清掉「生成失败」(两处失败各记各的)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    runManualMock.mockResolvedValueOnce({ success: false, message: 'agent 不存在' })
    const { result } = renderHook(() => useReportsData())
    await act(async () => {
      await result.current.generateNow()
    })
    expect(result.current.error).toContain('agent 不存在')

    const listCallsBefore = listMock.mock.calls.length
    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
    await act(async () => {})
    expect(listMock.mock.calls.length).toBeGreaterThan(listCallsBefore)
    expect(result.current.error).toContain('agent 不存在')
  })

  it('加载失败的提示与生成失败的提示同时存在时,先显示加载失败', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    runManualMock.mockResolvedValueOnce({ success: false, message: 'agent 不存在' })
    const { result } = renderHook(() => useReportsData())
    await act(async () => {
      await result.current.generateNow()
    })
    listMock.mockResolvedValueOnce({ success: false, error: 'dir gone' })
    await act(async () => {
      await result.current.fetchList()
    })
    expect(result.current.error).toContain('dir gone')
    // 加载恢复 → 退回显示生成失败
    await act(async () => {
      await result.current.fetchList()
    })
    expect(result.current.error).toContain('agent 不存在')
  })

  it('生成进行中不挂着上一次的失败;生成失败时错误留着', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    runManualMock.mockResolvedValueOnce({ success: false, message: 'agent 不存在' })
    const { result } = renderHook(() => useReportsData())
    await act(async () => {
      await result.current.generateNow()
    })
    expect(result.current.error).toContain('agent 不存在')

    let finish: (value: unknown) => void = () => {}
    runManualMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    let running: Promise<void> | undefined
    act(() => {
      running = result.current.generateNow()
    })
    // 开始新一轮:旧错已清,进行中
    expect(result.current.error).toBeNull()
    expect(result.current.generating).toBe(true)

    await act(async () => {
      finish({ success: false, message: '又被拒了' })
      await running
    })
    expect(result.current.error).toContain('又被拒了')
  })
})
