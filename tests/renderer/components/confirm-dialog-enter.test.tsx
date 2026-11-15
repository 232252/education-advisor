// =============================================================
// batch 35 — 确认对话框 Enter 不得劫持取消按钮焦点
// document 级 keydown 不判焦点,Tab 聚焦"取消"后按 Enter 直接 onConfirm
// (危险删除误确认)。契约: 焦点在取消按钮时 Enter 走原生 click(取消),
// 不触发 onConfirm。
// =============================================================

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from '../../../src/renderer/components/ConfirmDialog'

describe('ConfirmDialog — Enter 焦点分支', () => {
  it('焦点在取消按钮时 Enter 触发取消而非确认', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    render(
      <ConfirmDialog
        open
        title="删除"
        message="确认删除?"
        confirmText="删除"
        cancelText="取消"
        variant="danger"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    )
    const cancelBtn = screen.getByRole('button', { name: '取消' })
    cancelBtn.focus()
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalled()
  })

  it('焦点在确认按钮时 Enter 仍确认(不回归)', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    render(
      <ConfirmDialog
        open
        title="删除"
        message="确认删除?"
        confirmText="删除"
        cancelText="取消"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    )
    const confirmBtn = screen.getByRole('button', { name: '删除' })
    confirmBtn.focus()
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalled()
  })
})