// =============================================================
// batch 255 — useAcademicsData:把 errors 交回页面,失败信封要记进去
//
// 缺陷形态:hook 的头注释写着「迁移后改为通过 errors 暴露」,可返回值里没有 errors;
// 配置 / 考试列表经旧 unwrapApiData,失败落成 null / []。学业页于是显示「没有考试」。
// =============================================================

import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listExams: vi.fn(),
  getConfig: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    academic: { listExams: mocks.listExams, getConfig: mocks.getConfig },
  }),
}))
vi.mock('../../../../src/renderer/stores/student/store', () => ({
  useStudentStore: { getState: () => ({ fetchItems: async () => [] }) },
}))
vi.mock('../../../../src/renderer/stores/class/store', () => ({
  useClassStore: { getState: () => ({ fetchItems: async () => [] }) },
}))

import { useAcademicsData } from '../../../../src/renderer/pages/Academics/hooks/useAcademicsData'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listExams.mockResolvedValue({ success: true, data: [{ id: 'e1', name: '期中' }] })
  mocks.getConfig.mockResolvedValue({ success: true, data: { subjects: [] } })
})

describe('useAcademicsData — 失败要能被页面看到', () => {
  it('考试列表回失败信封 → errors.exams 带着原因,数据落兜底', async () => {
    mocks.listExams.mockResolvedValue({ success: false, error: 'db locked' })
    const { result } = renderHook(() => useAcademicsData())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.errors.exams?.message).toContain('db locked')
    expect(result.current.data.exams).toEqual([])
    expect(result.current.readyKeys.has('exams')).toBe(true)
  })

  it('配置回失败信封 → errors.config', async () => {
    mocks.getConfig.mockResolvedValue({ success: false, error: 'config broken' })
    const { result } = renderHook(() => useAcademicsData())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.errors.config?.message).toContain('config broken')
    expect(result.current.data.config).toBeNull()
  })

  it('全部成功 → errors 为空', async () => {
    const { result } = renderHook(() => useAcademicsData())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.errors).toEqual({})
    expect(result.current.data.exams).toEqual([{ id: 'e1', name: '期中' }])
  })
})
