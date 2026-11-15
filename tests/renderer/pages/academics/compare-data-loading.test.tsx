// =============================================================
// batch 43 — useCompareData 切到无效组合不得悬挂 loading
// in-flight 时切到无效组合(同考试),早退分支不重置 loading,
// 旧代际 finally 被守卫跳过 → 骨架屏永挂。
// 契约: 切到无效组合后 loading 复位 false。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getClassGrades: vi.fn(),
  getConductEvents: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    academic: { getClassGrades: mocks.getClassGrades },
    eaa: { range: mocks.getConductEvents },
  }),
  getErrorMessage: (_r: unknown, f: string) => f,
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useCompareData } from '../../../../src/renderer/pages/Academics/hooks/useCompareData'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

const students = [{ name: '张三', class_id: 'G7-1', status: 'Active' }] as never
const subjects = [{ id: 'math', name: '数学' }] as never
const examA = { id: 'exA', name: '期中', date: '2026-01-01', subjects: ['math'] } as never
const examB = { id: 'exB', name: '期末', date: '2026-02-01', subjects: ['math'] } as never

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getConductEvents.mockResolvedValue({ success: true, data: { events: [] } })
})

describe('useCompareData — 无效组合 loading 复位', () => {
  it('加载在途切到同考试(无效)后 loading 复位 false', async () => {
    const gate = deferred<{ success: boolean; data: Record<string, unknown> }>()
    mocks.getClassGrades.mockImplementation(() => gate.promise)

    const { result } = renderHook(() => useCompareData({ students, subjects, exams: [examA, examB] }))
    await flush()
    // 默认选中最近两场,加载在途 → loading true
    expect(result.current.loading).toBe(true)

    // 把 B 设成与 A 相同 → examAId===examBId(无效组合),触发早退分支
    act(() => {
      result.current.setExamBId('exA')
    })
    await flush()

    // 无效组合不得悬挂 loading
    expect(result.current.loading).toBe(false)

    // 收尾在途请求
    gate.resolve({ success: true, data: {} })
    await flush()
  })
})