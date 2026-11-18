// batch 120 — useConductEvents 切换考试对不清旧数据(瞬态串台)
// 换 pair 后未先 setEvents(null),新请求在途期间上一对考试的事件仍被
// metrics 消费(代际守卫只防晚到覆盖,不防在途展示)。

import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ range: vi.fn() }))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ eaa: { range: mocks.range } }),
}))

import { useConductEvents } from '../../../src/renderer/hooks/useExamPair'
import type { ExamDef } from '../../../src/shared/types'

function exam(id: string, date: string): ExamDef {
  return { id, name: id, date, subjects: [] } as unknown as ExamDef
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

const exams = [exam('e1', '2026-01-01'), exam('e2', '2026-02-01'), exam('e3', '2026-03-01')]
const oldEvents = [{ id: 'ev-old', student_name: '张三', score_delta: 2 }]

describe('useConductEvents — 切换清旧', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('切到新考试对在途期间 events 为 null(缺陷形态: 旧事件串台)', async () => {
    mocks.range.mockResolvedValueOnce({ success: true, data: { events: oldEvents } })
    const { result, rerender } = renderHook(
      ({ a, b }) => useConductEvents(exams, a, b, 100),
      { initialProps: { a: 'e1', b: 'e2' } },
    )
    await waitFor(() => expect(result.current).toEqual(oldEvents))

    const gate = deferred<{ success: boolean; data: { events: unknown[] } }>()
    mocks.range.mockImplementationOnce(() => gate.promise)
    rerender({ a: 'e2', b: 'e3' })
    // 新请求在途 — 旧考试对的事件不得继续展示
    await waitFor(() => expect(mocks.range).toHaveBeenCalledTimes(2))
    expect(result.current).toBeNull()

    gate.resolve({ success: true, data: { events: [] } })
    await waitFor(() => expect(result.current).toEqual([]))
  })

  it('无效组合置 null(回归锚)', async () => {
    mocks.range.mockResolvedValue({ success: true, data: { events: oldEvents } })
    const { result } = renderHook(() => useConductEvents(exams, '', '', 100))
    await waitFor(() => expect(result.current).toBeNull())
    expect(mocks.range).not.toHaveBeenCalled()
  })
})