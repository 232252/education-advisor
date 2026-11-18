// =============================================================
// batch 102 — useReportsData generateNow 的 5s 刷新定时器无清理
// setTimeout(() => void fetchList(), 5000) 无 ref/卸载清理:
// 离开报告中心后定时器仍触发 IPC 列表请求(P2-6 同型,
// useSchedulerData 已修对照)。契约: 卸载后推进 5s 不再发请求;
// 在挂载时延迟刷新照常。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  read: vi.fn(),
  runManual: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    reports: { list: mocks.list, read: mocks.read },
    agent: { runManual: mocks.runManual },
  }),
  errText: (e: unknown) => String(e),
}))

const { useReportsData } = await import('../../../../src/renderer/pages/Reports/hooks/useReportsData')

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  mocks.list.mockResolvedValue({ success: true, entries: [] })
  mocks.read.mockResolvedValue({ success: true, content: '' })
  mocks.runManual.mockResolvedValue({ success: true })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useReportsData — 延迟刷新定时器清理', () => {
  it('卸载后推进 5s 不再发列表请求(缺陷形态: 定时器照发)', async () => {
    const { result, unmount } = renderHook(() => useReportsData())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await result.current.generateNow()
    })
    const callsBefore = mocks.list.mock.calls.length
    unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    expect(mocks.list.mock.calls.length).toBe(callsBefore)
  })

  it('挂载中延迟刷新照常(回归锚)', async () => {
    const { result } = renderHook(() => useReportsData())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await result.current.generateNow()
    })
    const callsBefore = mocks.list.mock.calls.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    expect(mocks.list.mock.calls.length).toBeGreaterThan(callsBefore)
  })
})
