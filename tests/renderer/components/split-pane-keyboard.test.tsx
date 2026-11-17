// =============================================================
// batch 91 — SplitPane 无障碍语义必须兑现
// 缺陷: role=separator + tabIndex=0 + aria-valuenow/min/max 齐全,
// 却没有 onKeyDown — 键盘用户聚焦后无法调整分栏(语义撒谎);
// loadRatio 钳到硬编码 0.05-0.95,忽略调用方 minRatio/maxRatio。
// 契约: 方向键按 2% 步进调整并钳到 props 范围,Home/End 到边界,
// 持久化恢复值同样钳到 props 范围。
// =============================================================

import { fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (_k: string, def: string) => def }),
}))

import { SplitPane } from '../../../src/renderer/components/SplitPane'

function renderPane(props: Partial<Parameters<typeof SplitPane>[0]> = {}) {
  return render(
    <SplitPane storageKey="test.split" defaultRatio={0.5} {...props}>
      <div>left</div>
      <div>right</div>
    </SplitPane>,
  )
}

function separator(container: HTMLElement): HTMLElement {
  const el = container.querySelector('[role="separator"]')
  if (!el) throw new Error('separator not found')
  return el as HTMLElement
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('SplitPane — 键盘调整', () => {
  it('ArrowLeft 减 2% / ArrowRight 加 2%,aria-valuenow 同步', () => {
    const { container } = renderPane()
    const sep = separator(container)
    expect(sep.getAttribute('aria-valuenow')).toBe('50')
    fireEvent.keyDown(sep, { key: 'ArrowLeft' })
    expect(sep.getAttribute('aria-valuenow')).toBe('48')
    fireEvent.keyDown(sep, { key: 'ArrowRight' })
    fireEvent.keyDown(sep, { key: 'ArrowRight' })
    expect(sep.getAttribute('aria-valuenow')).toBe('52')
  })

  it('键盘调整钳到调用方 minRatio/maxRatio(非硬编码 0.05-0.95)', () => {
    const { container } = renderPane({ defaultRatio: 0.3, minRatio: 0.3, maxRatio: 0.6 })
    const sep = separator(container)
    fireEvent.keyDown(sep, { key: 'ArrowLeft' })
    expect(sep.getAttribute('aria-valuenow')).toBe('30')
    for (let i = 0; i < 20; i++) fireEvent.keyDown(sep, { key: 'ArrowRight' })
    expect(sep.getAttribute('aria-valuenow')).toBe('60')
  })

  it('Home 到 minRatio,End 到 maxRatio', () => {
    const { container } = renderPane({ minRatio: 0.25, maxRatio: 0.75 })
    const sep = separator(container)
    fireEvent.keyDown(sep, { key: 'End' })
    expect(sep.getAttribute('aria-valuenow')).toBe('75')
    fireEvent.keyDown(sep, { key: 'Home' })
    expect(sep.getAttribute('aria-valuenow')).toBe('25')
  })

  it('键盘调整后落盘 localStorage', () => {
    const { container } = renderPane()
    fireEvent.keyDown(separator(container), { key: 'ArrowLeft' })
    expect(Number.parseFloat(window.localStorage.getItem('test.split') ?? '')).toBeCloseTo(0.48)
  })
})

describe('SplitPane — 持久化恢复钳制', () => {
  it('恢复值钳到调用方范围而非硬编码 0.05-0.95', () => {
    window.localStorage.setItem('test.split', '0.9')
    const { container } = renderPane({ minRatio: 0.2, maxRatio: 0.6 })
    expect(separator(container).getAttribute('aria-valuenow')).toBe('60')
  })

  it('低于下限的恢复值钳到 minRatio', () => {
    window.localStorage.setItem('test.split', '0.1')
    const { container } = renderPane({ minRatio: 0.3, maxRatio: 0.8 })
    expect(separator(container).getAttribute('aria-valuenow')).toBe('30')
  })
})