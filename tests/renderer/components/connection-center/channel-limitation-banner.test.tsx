// =============================================================
// ChannelLimitationBanner — 限制文案渲染契约
// 锁定:已登记 key 渲染文案;未登记 key 整体不渲染(绝不把 key 原文
// 当文案显示给用户);无 key 不渲染。
// =============================================================

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ChannelLimitationBanner } from '../../../../src/renderer/components/connection-center/ChannelLimitationBanner'

afterEach(() => cleanup())

describe('ChannelLimitationBanner', () => {
  it('已登记的 key 渲染限制文案', () => {
    render(<ChannelLimitationBanner bannerKey="channels.qq.limitation" />)
    const banner = screen.getByTestId('channel-limitation-banner')
    expect(banner.getAttribute('data-banner-key')).toBe('channels.qq.limitation')
    expect(banner.textContent ?? '').not.toContain('channels.qq.limitation')
    expect((banner.textContent ?? '').length).toBeGreaterThan(10)
  })

  it('未登记的 key 不渲染横幅,且不把 key 原文显示出来', () => {
    const { container } = render(
      <ChannelLimitationBanner bannerKey="channels.not-registered.limitation" />,
    )
    expect(screen.queryByTestId('channel-limitation-banner')).toBeNull()
    expect(container.textContent ?? '').not.toContain('channels.not-registered.limitation')
  })

  it('没有 bannerKey 时不渲染', () => {
    const { container } = render(<ChannelLimitationBanner />)
    expect(container.firstChild).toBeNull()
  })
})
