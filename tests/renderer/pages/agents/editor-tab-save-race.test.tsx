// =============================================================
// batch 48 — EditorTab 保存后刷新不得回滚在途输入
// 复现: 点保存(onSave 挂起) → 教师继续敲字 → 保存成功拉新
// detail,content prop 变化 → effect 无条件 setText(content)
// 把保存期间的新输入冲回已保存快照,且 dirty=false。
// 契约: content 变化时若本地有未保存修改,保留本地文本与 dirty。
// =============================================================

import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { EditorTab } from '../../../../src/renderer/pages/Agents/components/EditorTab'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('EditorTab — 保存期间在途输入保护', () => {
  it('保存挂起时继续输入,保存成功刷新后新输入保留且仍未保存', async () => {
    const gate = deferred<void>()
    const onSave = vi.fn(() => gate.promise)
    const { rerender } = render(
      <EditorTab content="原始内容" placeholder="ph" onSave={onSave} />,
    )
    const textarea = screen.getByPlaceholderText('ph') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '原始内容+第一次编辑' } })
    fireEvent.click(screen.getByText('保存'))
    expect(onSave).toHaveBeenCalledWith('原始内容+第一次编辑')

    // 保存挂起期间继续敲字
    fireEvent.change(textarea, { target: { value: '原始内容+第一次编辑+第二次编辑' } })

    // 保存成功 → 父组件拉新 detail,content 变为已保存快照
    await act(async () => {
      gate.resolve()
      await Promise.resolve()
    })
    rerender(<EditorTab content="原始内容+第一次编辑" placeholder="ph" onSave={onSave} />)

    // 在途的第二次编辑必须保留,且仍标记未保存
    expect(textarea.value).toBe('原始内容+第一次编辑+第二次编辑')
    expect(screen.getByText('未保存')).toBeTruthy()
  })

  it('无本地修改时 content 刷新正常同步', () => {
    const { rerender } = render(
      <EditorTab content="v1" placeholder="ph" onSave={async () => {}} />,
    )
    rerender(<EditorTab content="v2" placeholder="ph" onSave={async () => {}} />)
    expect((screen.getByPlaceholderText('ph') as HTMLTextAreaElement).value).toBe('v2')
  })
})