// =============================================================
// HostConnectionBanner — 浏览器 WebUI / 远程访问里「与电脑断开了」的提示
// 覆盖: 平时不显示、reconnecting 时挂出来、连回来后短暂提示「已恢复」再收起、
//       一直在连着时收到 online 不闪提示、再次断线会取消「已恢复」的收尾
// =============================================================

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { announceHostConnection } from '../../../src/renderer/lib/host-connection'
import { HostConnectionBanner } from '../../../src/renderer/components/HostConnectionBanner'

const banner = () => screen.queryByTestId('host-connection-banner')

describe('HostConnectionBanner', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('平时不显示 (Electron 里永远走不到断线事件)', () => {
    render(<HostConnectionBanner />)
    expect(banner()).toBeNull()
  })

  it('断线时挂出来, 写明正在重连', () => {
    render(<HostConnectionBanner />)
    act(() => announceHostConnection('reconnecting'))
    expect(banner()?.dataset.state).toBe('reconnecting')
    expect(banner()?.textContent).toContain('正在重连')
  })

  it('连回来后提示「已恢复」, 两秒半后收起', () => {
    render(<HostConnectionBanner />)
    act(() => announceHostConnection('reconnecting'))
    act(() => announceHostConnection('online'))
    expect(banner()?.dataset.state).toBe('online')
    expect(banner()?.textContent).toContain('已恢复')
    act(() => vi.advanceTimersByTime(2500))
    expect(banner()).toBeNull()
  })

  it('一直连着的时候收到 online (首次连上) 不闪提示', () => {
    render(<HostConnectionBanner />)
    act(() => announceHostConnection('online'))
    expect(banner()).toBeNull()
  })

  it('「已恢复」还挂着时又断了: 立刻换回「正在重连」, 旧的收尾计时不再把它收掉', () => {
    render(<HostConnectionBanner />)
    act(() => announceHostConnection('reconnecting'))
    act(() => announceHostConnection('online'))
    act(() => vi.advanceTimersByTime(1000))
    act(() => announceHostConnection('reconnecting'))
    expect(banner()?.dataset.state).toBe('reconnecting')
    act(() => vi.advanceTimersByTime(5000))
    expect(banner()?.dataset.state).toBe('reconnecting')
  })

  it('卸载时不再监听, 也不留计时器', () => {
    const { unmount } = render(<HostConnectionBanner />)
    act(() => announceHostConnection('reconnecting'))
    act(() => announceHostConnection('online'))
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    fireEvent(window, new CustomEvent('ea:host-connection', { detail: { state: 'reconnecting' } }))
    expect(banner()).toBeNull()
  })
})
