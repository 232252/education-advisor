// batch 121 — useDebouncedCallback ms 变化不清在途 timer
// 文件头声称「卸载/re-render/fn 变化时清理」,cleanup 依赖 [] 仅卸载清理;
// ms 100→1000 后旧 timer 仍按 100ms 触发(契约漂移)。

import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDebouncedCallback } from '../../../src/renderer/hooks/useDebouncedCallback'

describe('useDebouncedCallback — ms 变化', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('ms 变大后旧延时不得触发(缺陷形态: 仍按旧 100ms 触发)', () => {
    const spy = vi.fn()
    const { result, rerender } = renderHook(({ ms }) => useDebouncedCallback(spy, ms), {
      initialProps: { ms: 100 },
    })
    result.current()
    rerender({ ms: 1000 })
    vi.advanceTimersByTime(150)
    expect(spy).not.toHaveBeenCalled()
  })

  it('同 ms 防抖行为不变(回归锚)', () => {
    const spy = vi.fn()
    const { result } = renderHook(() => useDebouncedCallback(spy, 100))
    result.current()
    vi.advanceTimersByTime(50)
    result.current()
    vi.advanceTimersByTime(99)
    expect(spy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('卸载清理不变(回归锚)', () => {
    const spy = vi.fn()
    const { result, unmount } = renderHook(() => useDebouncedCallback(spy, 100))
    result.current()
    unmount()
    vi.advanceTimersByTime(200)
    expect(spy).not.toHaveBeenCalled()
  })
})