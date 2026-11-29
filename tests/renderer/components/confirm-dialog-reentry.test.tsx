// =============================================================
// batch 257 — ConfirmDialog 不可重入
//
// 缺陷形态:document 级 keydown 对每一次 Enter 都调 onConfirm ——
//   ① 按住 Enter,系统的自动重复(keydown.repeat)每次都再确认一遍;
//   ② 确认动作是异步的(删除班级 / 删除定时任务:IPC + 刷新期间确认框还开着)时,再按 Enter、
//      再点确认,同一个动作被提交两次。
// 契约:
//   - onConfirm 返回 promise → 落定前确认按钮转圈(disabled + aria-busy),重复的 Enter / 点击不再触发;
//     落定后框还开着就可以再确认(失败的动作允许原地重试);reject 不留未处理拒绝;
//   - 框关掉再打开是一段新的:上一次没落定的 promise 不得挡住这一次;
//   - Enter 的自动重复在任何情况下都不算新的确认;
//   - 父组件重渲染让 onCancel 换了引用,不把焦点抢回确认按钮(焦点在取消按钮上时 Enter 走取消)。
// =============================================================

import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from '../../../src/renderer/components/ConfirmDialog'

function defer() {
  let resolve!: () => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const confirmButton = () => screen.getByRole('button', { name: '删除' }) as HTMLButtonElement

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ConfirmDialog — 异步确认不可重入', () => {
  it('onConfirm 返回 promise:落定前再按 Enter、再点确认都不再触发;按钮转圈', async () => {
    const pending = defer()
    const onConfirm = vi.fn(() => pending.promise)
    render(<ConfirmDialog open message="删除?" confirmText="删除" onConfirm={onConfirm} onCancel={vi.fn()} />)

    fireEvent.click(confirmButton())
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(confirmButton().disabled).toBe(true)
    expect(confirmButton().getAttribute('aria-busy')).toBe('true')

    fireEvent.keyDown(document, { key: 'Enter' })
    fireEvent.click(confirmButton())
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve()
    })
    // 落定后框还开着:按钮恢复,可以再确认
    expect(confirmButton().disabled).toBe(false)
    expect(confirmButton().getAttribute('aria-busy')).toBeNull()
    fireEvent.click(confirmButton())
    expect(onConfirm).toHaveBeenCalledTimes(2)
  })

  it('onConfirm 返回的 promise reject:不留未处理拒绝,处理中状态复位', async () => {
    const pending = defer()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onConfirm = vi.fn(() => pending.promise)
    render(<ConfirmDialog open message="删除?" confirmText="删除" onConfirm={onConfirm} onCancel={vi.fn()} />)
    fireEvent.click(confirmButton())
    await act(async () => {
      pending.reject(new Error('ipc down'))
    })
    expect(confirmButton().disabled).toBe(false)
    expect(errorSpy).toHaveBeenCalledTimes(1)
    expect(String(errorSpy.mock.calls[0])).toContain('ipc down')
  })

  it('框关掉再打开是一段新的:上一次没落定的 promise 不挡这一次', async () => {
    const pending = defer()
    const onConfirm = vi.fn(() => pending.promise)
    const { rerender } = render(
      <ConfirmDialog open message="删除?" confirmText="删除" onConfirm={onConfirm} onCancel={vi.fn()} />,
    )
    fireEvent.click(confirmButton())
    expect(confirmButton().disabled).toBe(true)

    rerender(<ConfirmDialog open={false} message="删除?" confirmText="删除" onConfirm={onConfirm} onCancel={vi.fn()} />)
    rerender(<ConfirmDialog open message="删除?" confirmText="删除" onConfirm={onConfirm} onCancel={vi.fn()} />)
    expect(confirmButton().disabled).toBe(false)

    // 上一次的 promise 这时才落定:不得影响这一段(此时可能正在处理中)
    const second = defer()
    onConfirm.mockReturnValue(second.promise)
    fireEvent.click(confirmButton())
    expect(confirmButton().disabled).toBe(true)
    await act(async () => {
      pending.resolve()
    })
    expect(confirmButton().disabled).toBe(true)
    await act(async () => {
      second.resolve()
    })
    expect(confirmButton().disabled).toBe(false)
  })

  it('同步的 onConfirm(不返回 promise):行为不变,每次确认都触发', () => {
    const onConfirm = vi.fn()
    render(<ConfirmDialog open message="删除?" confirmText="删除" onConfirm={onConfirm} onCancel={vi.fn()} />)
    fireEvent.click(confirmButton())
    fireEvent.click(confirmButton())
    expect(onConfirm).toHaveBeenCalledTimes(2)
    expect(confirmButton().disabled).toBe(false)
  })
})

describe('ConfirmDialog — Enter 的自动重复不算新的确认', () => {
  it('keydown.repeat 的 Enter 不触发 onConfirm;松手再按才算', () => {
    const onConfirm = vi.fn()
    render(<ConfirmDialog open message="删除?" confirmText="删除" onConfirm={onConfirm} onCancel={vi.fn()} />)
    fireEvent.keyDown(document, { key: 'Enter' })
    fireEvent.keyDown(document, { key: 'Enter', repeat: true })
    fireEvent.keyDown(document, { key: 'Enter', repeat: true })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalledTimes(2)
  })

  it('Escape 的自动重复 likewise 不重复取消', () => {
    const onCancel = vi.fn()
    render(<ConfirmDialog open message="删除?" confirmText="删除" onConfirm={vi.fn()} onCancel={onCancel} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.keyDown(document, { key: 'Escape', repeat: true })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})

describe('ConfirmDialog — 父组件重渲染不抢焦点', () => {
  it('焦点在取消按钮上时父组件重渲染(onCancel 换了引用):焦点不动,Enter 仍走取消', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const { rerender } = render(
      <ConfirmDialog open message="删除?" confirmText="删除" onConfirm={onConfirm} onCancel={onCancel} />,
    )
    const cancelBtn = screen.getByRole('button', { name: '取消' }) as HTMLButtonElement
    cancelBtn.focus()
    // 父组件重渲染:行内箭头函数每次都是新引用
    rerender(
      <ConfirmDialog open message="删除?" confirmText="删除" onConfirm={onConfirm} onCancel={() => onCancel()} />,
    )
    expect(document.activeElement).toBe(cancelBtn)
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('重渲染后回调用的是最新的那一份', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(
      <ConfirmDialog open message="删除?" confirmText="删除" onConfirm={first} onCancel={vi.fn()} />,
    )
    rerender(<ConfirmDialog open message="删除?" confirmText="删除" onConfirm={second} onCancel={vi.fn()} />)
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })
})
