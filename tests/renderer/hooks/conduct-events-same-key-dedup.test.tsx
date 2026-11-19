// batch 138 — useConductEvents 同键重渲染仍重复拉取
// 注释承诺"同键重渲染不重复拉取",但 prevKeyRef 只控制 setEvents(null),
// eaa.range IPC 在 effect 体内无条件发起;StrictMode 双挂载/键 A→B→A 往返
// 时每次重发 5000 条 range 查询。契约: 同键已有数据不重发。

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

const exams = [exam('e1', '2026-01-01'), exam('e2', '2026-02-01'), exam('e3', '2026-03-01')]
const events = [{ id: 'ev-1', student_name: '张三', score_delta: 2 }]

describe('useConductEvents — 同键去重', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.range.mockResolvedValue({ success: true, data: { events } })
  })

  it('同 props 重渲染不重发 range(缺陷形态: 每次重发)', async () => {
    const { result, rerender } = renderHook(
      ({ a, b }) => useConductEvents(exams, a, b, 100),
      { initialProps: { a: 'e1', b: 'e2' } },
    )
    await waitFor(() => expect(result.current).toEqual(events))
    expect(mocks.range).toHaveBeenCalledTimes(1)
    // 同键重渲染(StrictMode 双挂载/父组件重渲染)
    rerender({ a: 'e1', b: 'e2' })
    rerender({ a: 'e1', b: 'e2' })
    await waitFor(() => expect(result.current).toEqual(events))
    expect(mocks.range).toHaveBeenCalledTimes(1)
  })

  it('键 A→B→A 往返回到已有数据不重发(缺陷形态: 往返重发)', async () => {
    const { result, rerender } = renderHook(
      ({ a, b }) => useConductEvents(exams, a, b, 100),
      { initialProps: { a: 'e1', b: 'e2' } },
    )
    await waitFor(() => expect(result.current).toEqual(events))
    rerender({ a: 'e2', b: 'e3' })
    await waitFor(() => expect(mocks.range).toHaveBeenCalledTimes(2))
    rerender({ a: 'e1', b: 'e2' })
    await waitFor(() => expect(result.current).toEqual(events))
    // 回到 A 键若缓存命中不应第三次拉取
    expect(mocks.range).toHaveBeenCalledTimes(2)
  })

  it('切换键照常拉取(回归锚)', async () => {
    const { result, rerender } = renderHook(
      ({ a, b }) => useConductEvents(exams, a, b, 100),
      { initialProps: { a: 'e1', b: 'e2' } },
    )
    await waitFor(() => expect(result.current).toEqual(events))
    rerender({ a: 'e2', b: 'e3' })
    await waitFor(() => expect(mocks.range).toHaveBeenCalledTimes(2))
  })
})