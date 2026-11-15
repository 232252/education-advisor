// =============================================================
// useCtxMenuAction — 空串属性值是合法值,不得当缺失丢弃
//
// 缺陷: !value 把 data-ctx-*="" 当缺失,菜单动作被静默丢弃。
// 契约: 仅 null(属性不存在)才跳过;空串照常回调。
// =============================================================

import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useCtxMenuAction } from '../../../src/renderer/hooks/useCtxMenuAction'

function fire(action: string, target: HTMLElement) {
  document.dispatchEvent(new CustomEvent('ctx-menu-action', { detail: { action, target } }))
}

describe('useCtxMenuAction — 属性值边界', () => {
  it('空串属性值照常触发回调', () => {
    const onAction = vi.fn()
    renderHook(() => useCtxMenuAction('data-ctx-name', onAction))
    const el = document.createElement('div')
    el.setAttribute('data-ctx-name', '')
    fire('delete', el)
    expect(onAction).toHaveBeenCalledWith('delete', '', el)
  })

  it('属性不存在(null)不触发', () => {
    const onAction = vi.fn()
    renderHook(() => useCtxMenuAction('data-ctx-name', onAction))
    const el = document.createElement('div')
    fire('delete', el)
    expect(onAction).not.toHaveBeenCalled()
  })

  it('正常值照常触发(不回归)', () => {
    const onAction = vi.fn()
    renderHook(() => useCtxMenuAction('data-ctx-name', onAction))
    const el = document.createElement('div')
    el.setAttribute('data-ctx-name', '张三')
    fire('delete', el)
    expect(onAction).toHaveBeenCalledWith('delete', '张三', el)
  })
})