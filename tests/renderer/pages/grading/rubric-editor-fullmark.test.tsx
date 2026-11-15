// =============================================================
// batch 43 — RubricEditor 清空满分不得静默写 0
// fullMark: Number(e.target.value),清空输入得 0 并上抛(min=0 不拦
// onChange),总分随之塌掉。契约: 清空/非法输入不上抛 0(保留原值或拒绝)。
// =============================================================

import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { RubricQuestion } from '../../../../src/shared/types'

vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFiles: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: {} }),
}))

import { RubricEditor } from '../../../../src/renderer/pages/Grading/components/RubricEditor'

const initial: RubricQuestion[] = [
  { id: 'q-1', order: 1, title: '第一题', fullMark: 10, referenceAnswer: '', presetMarks: [] },
] as never

function Wrapper({ onChange }: { onChange: (next: RubricQuestion[]) => void }) {
  const [value, setValue] = useState<RubricQuestion[]>(initial)
  return (
    <RubricEditor
      value={value}
      onChange={(next) => {
        setValue(next)
        onChange(next)
      }}
    />
  )
}

describe('RubricEditor — 满分清空守卫', () => {
  it('清空满分输入不上抛 fullMark:0', () => {
    const onChange = vi.fn()
    render(<Wrapper onChange={onChange} />)
    const input = screen.getByLabelText('满分') as HTMLInputElement
    fireEvent.change(input, { target: { value: '' } })
    // 清空不得把满分塌成 0
    const last = onChange.mock.calls.at(-1)?.[0] as RubricQuestion[] | undefined
    if (last) {
      expect(last[0].fullMark).not.toBe(0)
    }
  })

  it('合法满分正常上抛(回归锚)', () => {
    const onChange = vi.fn()
    render(<Wrapper onChange={onChange} />)
    const input = screen.getByLabelText('满分') as HTMLInputElement
    fireEvent.change(input, { target: { value: '20' } })
    const last = onChange.mock.calls.at(-1)?.[0] as RubricQuestion[]
    expect(last[0].fullMark).toBe(20)
  })
})