// batch 140 — useConductEvents 把业务失败永久缓存为 null
// res.success&&res.data ? events : null 后无条件 cache.set —
// success:false(EAA 瞬时错误)与"真无数据"不区分,键 A→B→A 往返命中缓存
// 永不重试,操行对比整列静默消失(catch 路径反而不缓存,口径不一致)。
// 契约: 仅 success:true 才写缓存。

import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useConductEvents } from '../../../src/renderer/hooks/useExamPair'
import type { ExamDef } from '../../../src/shared/types'

const mocks = vi.hoisted(() => ({ range: vi.fn() }))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ eaa: { range: mocks.range } }),
}))

function exam(id: string, date: string): ExamDef {
  return { id, name: id, date, subjects: [] } as unknown as ExamDef
}

const exams = [
  exam('e1', '2026-01-01'),
  exam('e2', '2026-02-01'),
  exam('e3', '2026-03-01'),
  exam('e4', '2026-04-01'),
]
const events = [{ id: 'ev-1', student_name: '张三', score_delta: 2 }]

describe('useConductEvents — 业务失败不缓存', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('首次 success:false 后往返重试呈现数据(缺陷形态: 失败缓存永不重试)', async () => {
    mocks.range
      .mockResolvedValueOnce({ success: false, error: 'EAA 瞬时错误' }) // A 首次失败
      .mockResolvedValueOnce({ success: true, data: { events } }) // B
      .mockResolvedValueOnce({ success: true, data: { events } }) // A 重试
    const { result, rerender } = renderHook(
      ({ a, b }) => useConductEvents(exams, a, b, 100),
      { initialProps: { a: 'e1', b: 'e2' } },
    )
    await waitFor(() => expect(mocks.range).toHaveBeenCalledTimes(1))
    // 切到 B(e3/e4 不同日期区间,避免与 A 键碰撞)
    rerender({ a: 'e3', b: 'e4' })
    await waitFor(() => expect(mocks.range).toHaveBeenCalledTimes(2))
    // 切回 A — 失败不应缓存,须重试并呈现数据
    rerender({ a: 'e1', b: 'e2' })
    await waitFor(() => expect(result.current).toEqual(events))
    expect(mocks.range).toHaveBeenCalledTimes(3)
  })

  it('真无数据(success:true 空 events)照常缓存(回归锚)', async () => {
    mocks.range.mockResolvedValue({ success: true, data: { events: [] } })
    const { result, rerender } = renderHook(
      ({ a, b }) => useConductEvents(exams, a, b, 100),
      { initialProps: { a: 'e1', b: 'e2' } },
    )
    await waitFor(() => expect(result.current).toEqual([]))
    rerender({ a: 'e3', b: 'e4' })
    await waitFor(() => expect(mocks.range).toHaveBeenCalledTimes(2))
    rerender({ a: 'e1', b: 'e2' })
    await waitFor(() => expect(result.current).toEqual([]))
    // 空数据是合法结果,缓存命中不重试
    expect(mocks.range).toHaveBeenCalledTimes(2)
  })
})