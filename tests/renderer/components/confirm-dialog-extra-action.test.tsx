// =============================================================
// 第 4 批(ADR 0023) — ConfirmDialog 的第三个按钮:「同意,这次剩下的也交给你」
// 委托授权是比「确认」更大的许可:必须是特意去点的——打开时的自动聚焦、
// 焦点在确认按钮上的 Enter、Esc 都落不到它上面。
// =============================================================

import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from '../../../src/renderer/components/ConfirmDialog'

const DELEGATE = '同意，这次剩下的也交给你'

function setup(props: Partial<ComponentProps<typeof ConfirmDialog>> = {}) {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  const onExtraAction = vi.fn()
  render(
    <ConfirmDialog
      open
      title="实验室台账写入"
      message="写入试管"
      confirmText="确认写入"
      cancelText="取消，不修改台账"
      onConfirm={onConfirm}
      onCancel={onCancel}
      extraActionText={DELEGATE}
      onExtraAction={onExtraAction}
      {...props}
    />,
  )
  return { onConfirm, onCancel, onExtraAction }
}

const buttonNames = () => screen.getAllByRole('button').map((button) => button.textContent)

describe('ConfirmDialog — 第三个按钮', () => {
  it('不传时还是原来两个按钮(现有调用点不受影响)', () => {
    render(<ConfirmDialog open title="删除" message="确认删除?" onConfirm={() => {}} onCancel={() => {}} />)
    expect(buttonNames()).toEqual(['取消', '确认'])
  })

  it('传了文字和动作:框里多一个这个文字的按钮,排在取消与确认前面', () => {
    setup()
    expect(buttonNames()).toEqual([DELEGATE, '取消，不修改台账', '确认写入'])
  })

  it('只传文字不传动作:不出这个按钮', () => {
    render(
      <ConfirmDialog
        open
        title="实验室台账写入"
        message="写入试管"
        onConfirm={() => {}}
        onCancel={() => {}}
        extraActionText={DELEGATE}
      />,
    )
    expect(buttonNames()).toEqual(['取消', '确认'])
  })

  it('打开时焦点在确认按钮上,不在第三个按钮上', () => {
    setup()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '确认写入' }))
  })

  it('点第三个按钮:只调它的动作,不确认也不取消', () => {
    const { onConfirm, onCancel, onExtraAction } = setup()
    fireEvent.click(screen.getByRole('button', { name: DELEGATE }))
    expect(onExtraAction).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('焦点在第三个按钮上按 Enter:触发它——不当成取消,也不确认', () => {
    const { onConfirm, onCancel, onExtraAction } = setup()
    screen.getByRole('button', { name: DELEGATE }).focus()
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(onExtraAction).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('按住不放的 Enter 自动重复不再触发', () => {
    const { onExtraAction } = setup()
    screen.getByRole('button', { name: DELEGATE }).focus()
    fireEvent.keyDown(document, { key: 'Enter' })
    fireEvent.keyDown(document, { key: 'Enter', repeat: true })
    expect(onExtraAction).toHaveBeenCalledTimes(1)
  })

  it('焦点在确认按钮上按 Enter、按 Esc:照旧确认 / 取消,碰不到第三个动作', () => {
    const { onConfirm, onCancel, onExtraAction } = setup()
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onExtraAction).not.toHaveBeenCalled()
  })

  /** 一个还没落定的第三个动作:返回 { onConfirm, onCancel, onExtraAction, extra, confirm, settle } */
  function pendingExtra() {
    let finish: (() => void) | undefined
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    const onExtraAction = vi.fn(() => pending)
    const { onConfirm, onCancel } = setup({ onExtraAction })
    return {
      onConfirm,
      onCancel,
      onExtraAction,
      extra: screen.getByRole('button', { name: DELEGATE }),
      confirm: screen.getByRole('button', { name: '确认写入' }),
      settle: async () => {
        await act(async () => {
          finish?.()
          await pending
        })
      },
    }
  }

  it('第三个动作没落定之前:两个按钮都转圈,重复的点击 / Enter 不再触发任何一个;落定后恢复', async () => {
    const { onConfirm, onCancel, onExtraAction, extra, confirm, settle } = pendingExtra()
    fireEvent.click(extra)
    expect(onExtraAction).toHaveBeenCalledTimes(1)
    // 确认与第三个按钮共用一段「处理中」:框里的动作一次只做一个
    expect(extra.getAttribute('aria-busy')).toBe('true')
    expect(confirm.getAttribute('aria-busy')).toBe('true')
    expect(extra.hasAttribute('disabled')).toBe(true)
    expect(confirm.hasAttribute('disabled')).toBe(true)
    // 处理中再点、再按 Enter(焦点在确认按钮上):哪个动作都不再调
    fireEvent.click(extra)
    fireEvent.click(confirm)
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(onExtraAction).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    await settle()
    expect(screen.getByRole('button', { name: DELEGATE }).getAttribute('aria-busy')).toBeNull()
    expect(screen.getByRole('button', { name: '确认写入' }).getAttribute('aria-busy')).toBeNull()
    // 落定后框还开着:这时按 Enter 才是确认
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('焦点在第三个按钮上、动作没落定:再按 Enter 不重复触发,也不会落到确认上', async () => {
    const { onConfirm, onExtraAction, extra, settle } = pendingExtra()
    extra.focus()
    fireEvent.click(extra)
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(onExtraAction).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
    await settle()
  })
})
