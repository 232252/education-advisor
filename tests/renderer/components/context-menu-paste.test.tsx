// =============================================================
// batch 36 — 右键粘贴须触发 React 受控输入 onChange
// 直写 el.value 经 React value tracker 缓存,随后 input 事件被判
// "无变化",onChange 不触发 → 界面有字 state 未更新,下次渲染回滚。
// 契约: 粘贴后受控 state 同步更新(onChange 触发)。
// =============================================================

import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (k: string) => (k === 'ctxMenu.paste' ? '粘贴' : k), lang: 'zh' }),
  tr: (k: string) => k,
  t: (k: string) => k,
}))

import { ContextMenu } from '../../../src/renderer/components/ContextMenu'

beforeEach(() => {
  Object.assign(navigator, {
    clipboard: { readText: vi.fn(async () => '粘贴内容'), writeText: vi.fn(async () => {}) },
  })
})

function Controlled() {
  const [value, setValue] = useState('')
  return (
    <div>
      <input data-testid="inp" value={value} onChange={(e) => setValue(e.target.value)} />
      <span data-testid="state">{value}</span>
    </div>
  )
}

describe('ContextMenu 粘贴 — 受控输入同步', () => {
  it('右键粘贴后受控 state 更新(onChange 触发)', async () => {
    render(
      <>
        <ContextMenu />
        <Controlled />
      </>,
    )
    const input = screen.getByTestId('inp')
    input.focus()
    fireEvent.contextMenu(input)
    const pasteItem = await screen.findByRole('menuitem', { name: '粘贴' })
    await act(async () => {
      fireEvent.click(pasteItem)
      await new Promise((r) => setTimeout(r, 20))
    })
    // 受控 state 必须同步(原直写 value 不触发 onChange → state 仍空)
    expect(screen.getByTestId('state').textContent).toBe('粘贴内容')
  })
})