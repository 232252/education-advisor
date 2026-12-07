// =============================================================
// Sheet — 紧凑布局下的全屏抽屉
// 覆盖: 就地渲染 (不挂到 body, 页面里的抽屉才铺不满整屏)、关着不渲染、
//       返回键与 Escape 关闭、打开时焦点落在返回键、关闭后焦点还回去
// =============================================================

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Sheet } from '../../../src/renderer/components/Sheet'

afterEach(cleanup)

describe('Sheet', () => {
  it('关着的时候什么都不渲染', () => {
    const { container } = render(
      <Sheet open={false} title="对话列表" onClose={vi.fn()}>
        <p>内容</p>
      </Sheet>,
    )
    expect(container.innerHTML).toBe('')
  })

  it('就地渲染在页面里, 不挂到 body; 自带返回键', () => {
    const { container } = render(
      <div data-testid="page">
        <Sheet open title="对话列表" onClose={vi.fn()} testId="the-sheet">
          <p>内容</p>
        </Sheet>
      </div>,
    )
    const dialog = screen.getByRole('dialog', { name: '对话列表' })
    expect(container.querySelector('[data-testid="page"]')?.contains(dialog)).toBe(true)
    expect(document.body.children).toHaveLength(1)
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.textContent).toContain('内容')
    expect(within(dialog).getByTestId('sheet-back')).toBeTruthy()
  })

  it('返回键与 Escape 都会关闭; 抽屉里的 Escape 不会同时关掉别的层', () => {
    const onClose = vi.fn()
    render(
      <Sheet open title="更多页面" onClose={onClose}>
        <p>内容</p>
      </Sheet>,
    )
    fireEvent.click(screen.getByTestId('sheet-back'))
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
    fireEvent.keyDown(document, { key: 'a' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('打开时焦点落在返回键, 关闭后还回原来的元素', () => {
    const opener = document.createElement('button')
    opener.textContent = '打开'
    document.body.append(opener)
    opener.focus()
    const { rerender } = render(
      <Sheet open={false} title="标题" onClose={vi.fn()}>
        <p>内容</p>
      </Sheet>,
    )
    rerender(
      <Sheet open title="标题" onClose={vi.fn()}>
        <p>内容</p>
      </Sheet>,
    )
    expect(document.activeElement).toBe(screen.getByTestId('sheet-back'))
    rerender(
      <Sheet open={false} title="标题" onClose={vi.fn()}>
        <p>内容</p>
      </Sheet>,
    )
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })
})
