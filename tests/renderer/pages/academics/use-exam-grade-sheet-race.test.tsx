// =============================================================
// batch 83 — useExamGradeSheet 须请求代际守卫(隐私/串台)
// 连点两场考试打印,慢的旧响应覆盖新 sheet(打印别班成绩单);closeSheet
// 后晚到响应 setSheet 使已关闭预览复活。姊妹 useStudentPrintData 已有
// reqGenRef,此 hook 缺失。契约: 代际令牌,旧响应/关闭后晚到不得写 sheet。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getClassGrades: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ academic: { getClassGrades: mocks.getClassGrades } }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useExamGradeSheet } from '../../../../src/renderer/pages/Academics/hooks/useExamGradeSheet'

const students = [{ name: '张三', class_id: 'G7-1' }] as never
const examA = { id: 'A', name: '甲班考', subjects: ['数学'], date: '2026-01-01' } as never
const examB = { id: 'B', name: '乙班考', subjects: ['数学'], date: '2026-02-01' } as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useExamGradeSheet — 代际守卫', () => {
  it('连点两场: 慢的旧响应不覆盖新 sheet', async () => {
    let resolveA: (v: unknown) => void = () => {}
    let resolveB: (v: unknown) => void = () => {}
    mocks.getClassGrades
      .mockImplementationOnce(() => new Promise((r) => (resolveA = r)))
      .mockImplementationOnce(() => new Promise((r) => (resolveB = r)))
    const { result } = renderHook(() => useExamGradeSheet(students, []))
    let pa: Promise<void>
    let pb: Promise<void>
    act(() => {
      pa = result.current.printSheet(examA)
    })
    act(() => {
      pb = result.current.printSheet(examB)
    })
    // 新考试 B 先返回
    await act(async () => {
      resolveB({ success: true, data: {} })
      await pb
    })
    expect(result.current.sheet?.exam.id).toBe('B')
    // 旧考试 A 晚到
    await act(async () => {
      resolveA({ success: true, data: {} })
      await pa
    })
    // 仍是 B(旧响应被代际守卫丢弃)
    expect(result.current.sheet?.exam.id).toBe('B')
  })

  it('closeSheet 后晚到响应不复活预览', async () => {
    let resolveA: (v: unknown) => void = () => {}
    mocks.getClassGrades.mockImplementationOnce(() => new Promise((r) => (resolveA = r)))
    const { result } = renderHook(() => useExamGradeSheet(students, []))
    let pa: Promise<void>
    act(() => {
      pa = result.current.printSheet(examA)
    })
    act(() => result.current.closeSheet())
    expect(result.current.sheet).toBeNull()
    await act(async () => {
      resolveA({ success: true, data: {} })
      await pa
    })
    // 已关闭,晚到响应不得复活
    expect(result.current.sheet).toBeNull()
  })

  it('单次打印正常出 sheet(回归锚)', async () => {
    mocks.getClassGrades.mockResolvedValue({ success: true, data: {} })
    const { result } = renderHook(() => useExamGradeSheet(students, []))
    await act(async () => {
      await result.current.printSheet(examA)
    })
    expect(result.current.sheet?.exam.id).toBe('A')
  })
})