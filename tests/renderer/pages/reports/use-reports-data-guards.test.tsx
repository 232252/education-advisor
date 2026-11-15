// =============================================================
// batch 31 — 报告中心 hook 三处防呆
// ① generateNow: runManual {success:false}(weekly-reporter 被删)
//    只 catch 异常 → 无提示。须查信封。
// ② select: 无 stale token,快速 A→B,A 晚到覆盖 B 内容。须令牌守卫。
// ③ onData: 选中项被外部删除后 `cur ?? list[0]` 对非空 cur 恒返回
//    原值 → 永不重选,预览停留已删报告。须不在列表时置 list[0]。
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearWindowApi, setWindowApi } from '../../helpers/window-api'

const listMock = vi.fn()
const readMock = vi.fn()
const runManualMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  setWindowApi({
    reports: { list: listMock, read: readMock },
    agent: { runManual: runManualMock },
  })
  listMock.mockResolvedValue({ success: true, entries: [] })
  readMock.mockResolvedValue({ success: true, content: '' })
  runManualMock.mockResolvedValue({ success: true })
})
afterEach(() => {
  clearWindowApi()
})

import { useReportsData } from '../../../../src/renderer/pages/Reports/hooks/useReportsData'

const entry = (name: string) => ({ name, size: 1, mtimeMs: 1, ext: '.md' })

describe('useReportsData — generateNow 失败信封', () => {
  it('runManual {success:false} → 呈现错误,不静默', async () => {
    runManualMock.mockResolvedValue({ success: false, message: 'agent 不存在' })
    const { result } = renderHook(() => useReportsData())
    await act(async () => {
      await result.current.generateNow()
    })
    expect(result.current.error).toBeTruthy()
    expect(result.current.generating).toBe(false)
  })
})

describe('useReportsData — select 竞态守卫', () => {
  it('快速 A→B: A 晚到响应不覆盖 B 内容', async () => {
    let resolveA: (v: { success: boolean; content: string }) => void = () => {}
    readMock.mockImplementation((name: string) => {
      if (name === 'A') return new Promise((r) => (resolveA = r))
      return Promise.resolve({ success: true, content: 'B的内容' })
    })
    const { result } = renderHook(() => useReportsData())
    act(() => {
      void result.current.select('A')
    })
    act(() => {
      void result.current.select('B')
    })
    await waitFor(() => expect(result.current.content).toBe('B的内容'))
    // A 的响应迟到
    await act(async () => {
      resolveA({ success: true, content: 'A的内容' })
    })
    // 仍显示 B(令牌守卫丢弃 A)
    expect(result.current.content).toBe('B的内容')
  })
})

describe('useReportsData — 选中项悬空重选', () => {
  it('选中报告被外部删除后刷新 → 重选列表首项', async () => {
    listMock.mockResolvedValue({ success: true, entries: [entry('A'), entry('B')] })
    const { result } = renderHook(() => useReportsData())
    await waitFor(() => expect(result.current.selectedName).toBe('A'))
    // 外部删除 A,列表只剩 B
    listMock.mockResolvedValue({ success: true, entries: [entry('B')] })
    await act(async () => {
      await result.current.fetchList()
    })
    await waitFor(() => expect(result.current.selectedName).toBe('B'))
  })
})