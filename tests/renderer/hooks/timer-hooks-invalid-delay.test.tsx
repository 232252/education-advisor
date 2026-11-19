// batch 133 — useAutoDismiss 默认时长/useDebouncedCallback ms 无非法值守卫
// useAutoDismiss 只对 override 做 finite&&>0 校验,默认 delayMs 裸传
// setTimeout:NaN/负数时提示瞬间消失;useDebouncedCallback ms 同样裸传,
// NaN 使防抖完全失效。useInterval 已修同型(batch131),口径不对称。

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAutoDismiss } from '../../../src/renderer/hooks/useAutoDismiss'
import { useDebouncedCallback } from '../../../src/renderer/hooks/useDebouncedCallback'

describe('useAutoDismiss — 非法默认时长', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([Number.NaN, -100, 0])('delayMs=%s 不立即清空(缺陷形态: 瞬间消失)', (bad) => {
    const setValue = vi.fn()
    const { result } = renderHook(() => useAutoDismiss(setValue, '', bad))
    act(() => {
      result.current('提示')
    })
    expect(setValue).toHaveBeenCalledWith('提示')
    act(() => {
      vi.advanceTimersByTime(10)
    })
    // 非法时长回退默认 3000ms,10ms 内不得清空
    expect(setValue).not.toHaveBeenCalledWith('')
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(setValue).toHaveBeenCalledWith('')
  })

  it('合法时长照常(回归锚)', () => {
    const setValue = vi.fn()
    const { result } = renderHook(() => useAutoDismiss(setValue, '', 1000))
    act(() => {
      result.current('提示')
      vi.advanceTimersByTime(1000)
    })
    expect(setValue).toHaveBeenCalledWith('')
  })
})

describe('useDebouncedCallback — 非法 ms', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('ms=NaN 不得立即触发(缺陷形态: 防抖失效)', () => {
    const fn = vi.fn()
    const { result } = renderHook(() => useDebouncedCallback(fn, Number.NaN))
    act(() => {
      result.current()
      vi.advanceTimersByTime(0)
    })
    expect(fn).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('ms=0 回退默认防抖窗口', () => {
    const fn = vi.fn()
    const { result } = renderHook(() => useDebouncedCallback(fn, 0))
    act(() => {
      result.current()
      vi.advanceTimersByTime(0)
    })
    expect(fn).not.toHaveBeenCalled()
  })

  it('合法 ms 照常(回归锚)', () => {
    const fn = vi.fn()
    const { result } = renderHook(() => useDebouncedCallback(fn, 100))
    act(() => {
      result.current()
      vi.advanceTimersByTime(99)
    })
    expect(fn).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(fn).toHaveBeenCalledTimes(1)
  })
})