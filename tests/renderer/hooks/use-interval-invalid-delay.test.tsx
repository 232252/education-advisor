// batch 131 — useInterval 对 NaN/0 间隔不设防→约 1ms 热循环
// 仅 null || <0 早退;NaN<0 为 false,setInterval(fn,NaN/0) 按最小间隔触发,
// 调用方传入计算出的非法间隔时 CPU 空转、请求风暴。

import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useInterval } from '../../../src/renderer/hooks/useInterval'

describe('useInterval — 非法间隔暂停', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([Number.NaN, 0, Number.POSITIVE_INFINITY])('delay=%s 不触发(缺陷形态: 热循环)', (bad) => {
    const cb = vi.fn()
    renderHook(() => useInterval(cb, bad))
    vi.advanceTimersByTime(10000)
    expect(cb).not.toHaveBeenCalled()
  })

  it('null 暂停行为不变(回归锚)', () => {
    const cb = vi.fn()
    renderHook(() => useInterval(cb, null))
    vi.advanceTimersByTime(10000)
    expect(cb).not.toHaveBeenCalled()
  })

  it('负数暂停行为不变(回归锚)', () => {
    const cb = vi.fn()
    renderHook(() => useInterval(cb, -100))
    vi.advanceTimersByTime(10000)
    expect(cb).not.toHaveBeenCalled()
  })

  it('合法间隔照常触发(回归锚)', () => {
    const cb = vi.fn()
    renderHook(() => useInterval(cb, 1000))
    vi.advanceTimersByTime(3500)
    expect(cb).toHaveBeenCalledTimes(3)
  })
})