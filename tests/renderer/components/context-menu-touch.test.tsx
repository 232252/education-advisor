// =============================================================
// ContextMenu — 触屏 (主输入是粗指针, 即手机) 上的行为
// 覆盖: 带 [data-ctx-menu] 的元素长按呼出菜单、行加高、
//       手指一移动 (滚动) 或提前抬起就不弹、长按后的补发 click 不再触发这一行、
//       Android 长按补来的 contextmenu 不把已打开的菜单重开、
//       输入框与正文不拦也不替换 (留给系统长按菜单)、
//       openContextMenuFor (卡片上的「更多」按钮) 走同一条路
// 桌面行为由同目录 context-menu.test.tsx / context-menu-paste.test.tsx 覆盖, 这里不动。
// =============================================================

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextMenu, openContextMenuFor } from '../../../src/renderer/components/ContextMenu'

function harness() {
  const custom = document.createElement('div')
  custom.setAttribute(
    'data-ctx-menu',
    JSON.stringify([
      { label: '查看', action: 'view' },
      { label: '删除', action: 'delete', variant: 'danger' },
    ]),
  )
  custom.textContent = '张三'
  const input = document.createElement('input')
  input.value = 'hello'
  const plain = document.createElement('div')
  plain.textContent = 'plain area'
  document.body.append(custom, input, plain)
  return { custom, input, plain }
}

/** jsdom 没有 TouchEvent: 手搓一个带 touches 的事件 */
function touch(el: Element, type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel', x: number, y: number) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { touches: type === 'touchend' || type === 'touchcancel' ? [] : [{ clientX: x, clientY: y }] })
  el.dispatchEvent(event)
}

const menuItems = () => screen.queryAllByRole('menuitem')

describe('ContextMenu 触屏', () => {
  let els: ReturnType<typeof harness>

  function mountTouch() {
    // 触屏的两处判据: 主输入是粗指针; 浏览器派发触摸事件
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }))
    Object.defineProperty(window, 'ontouchstart', { value: null, configurable: true })
    render(<ContextMenu />)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    els = harness()
  })
  afterEach(() => {
    cleanup()
    for (const el of [els.custom, els.input, els.plain]) el.remove()
    delete (window as { ontouchstart?: unknown }).ontouchstart
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('长按带 [data-ctx-menu] 的元素 450ms 后呼出菜单, 行加高到手指点得中', () => {
    mountTouch()
    touch(els.custom, 'touchstart', 100, 100)
    act(() => vi.advanceTimersByTime(400))
    expect(menuItems()).toHaveLength(0)
    act(() => vi.advanceTimersByTime(50))
    expect(menuItems()).toHaveLength(2)
    expect(menuItems()[0].className).toContain('py-3')
    const menu = screen.getByRole('menu')
    expect(menu.style.width).toBe('200px')
  })

  it('手指移动超过容差 (在滚动) 或提前抬起, 不弹菜单', () => {
    mountTouch()
    touch(els.custom, 'touchstart', 100, 100)
    touch(els.custom, 'touchmove', 100, 130)
    vi.advanceTimersByTime(600)
    expect(menuItems()).toHaveLength(0)

    touch(els.custom, 'touchstart', 100, 100)
    touch(els.custom, 'touchend', 100, 100)
    vi.advanceTimersByTime(600)
    expect(menuItems()).toHaveLength(0)
  })

  it('长按弹菜单后松手补出来的 click 不触发行本身的点击', () => {
    mountTouch()
    const rowClick = vi.fn()
    els.custom.addEventListener('click', rowClick)
    touch(els.custom, 'touchstart', 100, 100)
    vi.advanceTimersByTime(450)
    touch(els.custom, 'touchend', 100, 100)
    fireEvent.click(els.custom)
    expect(rowClick).not.toHaveBeenCalled()
    // 过了抑制窗口, 点击恢复
    vi.advanceTimersByTime(700)
    fireEvent.click(els.custom)
    expect(rowClick).toHaveBeenCalledTimes(1)
  })

  it('Android 长按后补发的 contextmenu 不把已经打开的菜单重开', () => {
    mountTouch()
    touch(els.custom, 'touchstart', 100, 100)
    act(() => vi.advanceTimersByTime(450))
    const first = screen.getByRole('menu')
    fireEvent.contextMenu(els.custom, { clientX: 300, clientY: 300 })
    expect(screen.getAllByRole('menu')).toHaveLength(1)
    expect(screen.getByRole('menu')).toBe(first)
    expect(first.style.left).toBe('100px')
  })

  it('触屏上输入框与正文不拦也不替换: 没有自定义菜单, 默认事件不被取消', () => {
    mountTouch()
    // fireEvent 返回 false = preventDefault 被调用过
    expect(fireEvent.contextMenu(els.input, { clientX: 10, clientY: 10 })).toBe(true)
    expect(menuItems()).toHaveLength(0)
    expect(fireEvent.contextMenu(els.plain, { clientX: 10, clientY: 10 })).toBe(true)
    expect(menuItems()).toHaveLength(0)
    touch(els.input, 'touchstart', 10, 10)
    vi.advanceTimersByTime(600)
    expect(menuItems()).toHaveLength(0)
  })

  it('自定义元素上的 contextmenu 仍然取消默认菜单', () => {
    mountTouch()
    expect(fireEvent.contextMenu(els.custom, { clientX: 10, clientY: 10 })).toBe(false)
    expect(menuItems()).toHaveLength(2)
  })

  it('openContextMenuFor: 从「更多」按钮打开同一个元素的菜单, 位置贴着按钮', () => {
    mountTouch()
    const more = document.createElement('button')
    more.textContent = '更多'
    els.custom.append(more)
    more.getBoundingClientRect = () => ({ right: 360, bottom: 80 }) as DOMRect
    act(() => openContextMenuFor(els.custom, more))
    expect(menuItems()).toHaveLength(2)
    const menu = screen.getByRole('menu')
    // 触屏菜单宽 200: 靠右的按钮会被钳回视口内
    const px = (value: string): number => Number(value.replace('px', ''))
    expect(px(menu.style.left)).toBe(Math.min(360, window.innerWidth - 200 - 4))
    expect(px(menu.style.top)).toBe(80)
  })
})

describe('ContextMenu 桌面 (主输入不是粗指针) 不受触屏监听影响', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('有触摸事件但没有粗指针: 长按不弹菜单, 右键照常', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false }))
    Object.defineProperty(window, 'ontouchstart', { value: null, configurable: true })
    const el = document.createElement('div')
    el.setAttribute('data-ctx-menu', JSON.stringify([{ label: '查看', action: 'view' }]))
    document.body.append(el)
    render(<ContextMenu />)
    touch(el, 'touchstart', 10, 10)
    vi.advanceTimersByTime(600)
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0)
    fireEvent.contextMenu(el, { clientX: 10, clientY: 10 })
    expect(screen.getAllByRole('menuitem')).toHaveLength(1)
    expect(screen.getByRole('menuitem').className).toContain('py-1.5')
    el.remove()
    delete (window as { ontouchstart?: unknown }).ontouchstart
    vi.unstubAllGlobals()
  })
})
