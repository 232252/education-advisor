// =============================================================
// batch 39 — NumberSettingRow 无 invalidToast 模式也须守 min/max
// 未传 invalidToast 时直接 onSave(path, Number(value)):清空输入
// → Number('')=0,负数/超界值原样写入。ChatSection 的 chat.maxTokens
// (min 512)/compaction.* 均走此路径,主进程 validation 只拒 NaN/Infinity,
// 0 与 -100 可持久化破坏 token 预算。
// 契约: 提供 min/max 时,无 invalidToast 模式也拒绝越界/空值写入(不 onSave)。
// =============================================================

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NumberSettingRow } from '../../../../src/renderer/pages/Settings/components/NumberSettingRow'

vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

function setup(onSave: (path: string, value: unknown) => void) {
  render(
    <NumberSettingRow
      path="chat.maxTokens"
      label="最大 Token 数"
      value={4096}
      min={512}
      max={200000}
      step={512}
      onSave={onSave}
    />,
  )
  return screen.getByRole('spinbutton') as HTMLInputElement
}

describe('NumberSettingRow — 无 invalidToast 模式范围守卫', () => {
  it('清空输入(→0)不得写入低于 min 的值', () => {
    const onSave = vi.fn()
    const input = setup(onSave)
    fireEvent.change(input, { target: { value: '' } })
    // 0 < min(512),不得 onSave
    expect(onSave).not.toHaveBeenCalled()
  })

  it('负数不得写入', () => {
    const onSave = vi.fn()
    const input = setup(onSave)
    fireEvent.change(input, { target: { value: '-100' } })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('超上限不得写入', () => {
    const onSave = vi.fn()
    const input = setup(onSave)
    fireEvent.change(input, { target: { value: '999999' } })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('范围内合法值正常写入(回归锚)', () => {
    const onSave = vi.fn()
    const input = setup(onSave)
    fireEvent.change(input, { target: { value: '8192' } })
    expect(onSave).toHaveBeenCalledWith('chat.maxTokens', 8192)
  })
})