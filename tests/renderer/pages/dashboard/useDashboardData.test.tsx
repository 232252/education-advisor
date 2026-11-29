// =============================================================
// batch 255 — useDashboardData:失败信封要进 errors,不能落成「没有数据」
//
// 缺陷形态:6 个 fetcher 写的是 `r.success && r.data ? r.data : 兜底`,主进程把抛错转成
// { success:false } 信封(对渲染层这就是失败的正常形状),于是 useMultiLoader 的 errors 恒空,
// DashboardPage 那条「N 项数据加载失败」永远不出现 —— EAA 没就绪时首页显示一排 0,像学校没有数据。
// =============================================================

import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  stats: vi.fn(),
  summary: vi.fn(),
  ranking: vi.fn(),
  info: vi.fn(),
  tag: vi.fn(),
  range: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    eaa: {
      stats: mocks.stats,
      summary: mocks.summary,
      ranking: mocks.ranking,
      info: mocks.info,
      tag: mocks.tag,
      range: mocks.range,
    },
  }),
}))
vi.mock('../../../../src/renderer/stores/student/store', () => ({
  useStudentStore: { getState: () => ({ fetchItems: async () => [] }) },
}))
vi.mock('../../../../src/renderer/stores/class/store', () => ({
  useClassStore: { getState: () => ({ fetchItems: async () => [] }) },
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { useDashboardData } from '../../../../src/renderer/pages/Dashboard/hooks/useDashboardData'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.stats.mockResolvedValue({ success: true, data: { summary: { total: 10 } } })
  mocks.summary.mockResolvedValue({ success: true, data: { byClass: [] } })
  mocks.ranking.mockResolvedValue({ success: true, data: { ranking: [{ name: '张三' }] } })
  mocks.info.mockResolvedValue({ success: true, data: { version: '1' } })
  mocks.tag.mockResolvedValue({ success: true, data: { tags: [] } })
  mocks.range.mockResolvedValue({ success: true, data: { events: [] } })
})

describe('useDashboardData — 失败信封进 errors', () => {
  it('stats 回失败信封 → errors.stats 带着原因;数据落兜底', async () => {
    mocks.stats.mockResolvedValue({ success: false, error: 'EAA 未就绪' })
    const { result } = renderHook(() => useDashboardData())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.errors.stats?.message).toContain('EAA 未就绪')
    expect(result.current.stats).toBeNull()
    // 其余几份不受影响
    expect(result.current.ranking).toEqual([{ name: '张三' }])
    expect(Object.keys(result.current.errors)).toEqual(['stats'])
  })

  it('全部成功 → errors 为空', async () => {
    const { result } = renderHook(() => useDashboardData())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.errors).toEqual({})
    expect(result.current.stats).toEqual({ summary: { total: 10 } })
  })

  it('成功但没有 data → 落兜底,不算失败', async () => {
    mocks.ranking.mockResolvedValue({ success: true, data: {} })
    const { result } = renderHook(() => useDashboardData())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.ranking).toEqual([])
    expect(result.current.errors).toEqual({})
  })
})
