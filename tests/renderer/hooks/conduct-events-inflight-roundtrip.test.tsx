// batch 139 — useConductEvents 在途往返/StrictMode 双挂载后数据永久丢失
// batch138 引入:键 A 在途时切 B 再切回 A,inflightRef.has(A) 命中早退不重发
// 也不订阅;A 的原始闭包已被 cleanup 置 cancelled=true,resolve 时 cache.set
// 但 if(!cancelled) setEvents 跳过。effect deps 不再变化 → events 永停 null。
// StrictMode 首载双挂载同型必现。契约: resolve 按当前活跃键判定而非闭包 cancelled。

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
const eventsA = [{ id: 'ev-A', student_name: '张三', score_delta: 2 }]
const eventsB = [{ id: 'ev-B', student_name: '李四', score_delta: 3 }]

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('useConductEvents — 在途往返', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('A 在途切 B 再切回 A,A resolve 后数据不丢(缺陷形态: 永停 null)', async () => {
    const gateA = deferred<{ success: boolean; data: { events: unknown[] } }>()
    const gateB = deferred<{ success: boolean; data: { events: unknown[] } }>()
    mocks.range
      .mockImplementationOnce(() => gateA.promise) // A 第一次
      .mockImplementationOnce(() => gateB.promise) // B
    const { result, rerender } = renderHook(
      ({ a, b }) => useConductEvents(exams, a, b, 100),
      { initialProps: { a: 'e1', b: 'e2' } },
    )
    // A 在途时切到 B
    rerender({ a: 'e2', b: 'e3' })
    gateB.resolve({ success: true, data: { events: eventsB } })
    await waitFor(() => expect(result.current).toEqual(eventsB))
    // 切回 A — inflight 命中早退,但 A 的原始闭包已 cancelled
    rerender({ a: 'e1', b: 'e2' })
    gateA.resolve({ success: true, data: { events: eventsA } })
    // A 的数据必须最终呈现,不得永停 null
    await waitFor(() => expect(result.current).toEqual(eventsA))
  })

  it('StrictMode 双挂载首载数据不丢(缺陷形态: 首挂载 cancelled 次挂载早退)', async () => {
    const gate = deferred<{ success: boolean; data: { events: unknown[] } }>()
    mocks.range.mockImplementationOnce(() => gate.promise)
    const { result } = renderHook(
      () => useConductEvents(exams, 'e1', 'e2', 100),
      { strictMode: true },
    )
    gate.resolve({ success: true, data: { events: eventsA } })
    await waitFor(() => expect(result.current).toEqual(eventsA))
  })
})