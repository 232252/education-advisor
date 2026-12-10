// =============================================================
// SecretInput — 「显示 / 隐藏」按钮的点按区域跟着紧凑布局走 (ADR 0015)
// 手机上原样只有十几像素高, 点不着; 紧凑布局下补到 40px。
// 断点从 767px 提到 1023px 之后 (ADR 0025), 不能再借 Tailwind 的 max-md: (平板竖屏是紧凑布局, 却已经过了 md)。
// =============================================================

import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const layout = vi.hoisted(() => ({ compact: false }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

import { SecretInput } from '../../../../src/renderer/pages/Settings/components/SecretInput'

const toggleClasses = (): string[] => {
  render(<SecretInput value="sk-placeholder" onChange={() => {}} />)
  return screen.getByRole('button', { name: '显示' }).className.split(/\s+/)
}

describe('SecretInput — 显示 / 隐藏按钮的点按区域', () => {
  it('紧凑布局 (手机、平板竖屏) 下不低于 40px, 左右也留出可点的宽度', () => {
    layout.compact = true
    expect(toggleClasses()).toEqual(expect.arrayContaining(['min-h-10', 'px-2.5']))
  })

  it('桌面布局下外观不变', () => {
    layout.compact = false
    const classes = toggleClasses()
    expect(classes).not.toContain('min-h-10')
    expect(classes).toContain('px-1.5')
  })

  it.each([
    [true],
    [false],
  ])('不再借 Tailwind 的 md / max-md 断点 (紧凑布局 = %s)', (compact) => {
    layout.compact = compact
    expect(toggleClasses().filter((name) => /^(max-)?md:/.test(name))).toEqual([])
  })
})
