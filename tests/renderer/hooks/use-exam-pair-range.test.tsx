// =============================================================
// useConductEvents — 考试 A 晚于 B 时区间不得静默失败
// ExamPairSelector 不限先后,选 A.date > B.date 时 eaa.range(start>end)
// 被拒 → catch 置 null → 操行对比整列消失无提示。
// 期望: 自动按日期升序查询,操行数据正常返回。
// =============================================================

import type { ExamDef } from '@shared/types'
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ range: vi.fn() }))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ eaa: { range: mocks.range } }),
}))

import { useConductEvents } from '../../../src/renderer/hooks/useExamPair'

const exam = (id: string, date: string): ExamDef =>
  ({ id, name: id, date, type: 'quiz', semester: '2026春', subjects: [], createdAt: '' }) as ExamDef

beforeEach(() => {
  vi.clearAllMocks()
  mocks.range.mockResolvedValue({ success: true, data: { events: [{ event_id: 'e1' }] } })
})

describe('useConductEvents — 日期区间排序', () => {
  it('A 晚于 B 时自动交换日期查询,操行数据非 null', async () => {
    const exams = [exam('early', '2026-01-01'), exam('late', '2026-03-01')]
    const { result } = renderHook(() => useConductEvents(exams, 'late', 'early', 100))
    await waitFor(() => expect(result.current).not.toBeNull())
    // 查询区间必须升序: start=早, end=晚
    expect(mocks.range).toHaveBeenCalledWith('2026-01-01', '2026-03-01', 100)
  })

  it('A 早于 B 时按原序查询', async () => {
    const exams = [exam('early', '2026-01-01'), exam('late', '2026-03-01')]
    const { result } = renderHook(() => useConductEvents(exams, 'early', 'late', 100))
    await waitFor(() => expect(result.current).not.toBeNull())
    expect(mocks.range).toHaveBeenCalledWith('2026-01-01', '2026-03-01', 100)
  })
})