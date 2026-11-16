// =============================================================
// batch 68 — RubricEditor 扣分点清空静默写 0
// updateMark(..., {points: Number(e.target.value)}):清空输入
// Number('')=0,教师把 -2 改空即变 0 分扣分点;cleanPresetMarks
// 只滤 NaN 不滤 0,落盘保留。同文件 fullMark 已有守卫(batch43),
// 扣分点漏网。契约: 清空/非法不上抛(保留原值);合法值正常更新。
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
  {
    id: 'q-1',
    order: 1,
    title: '第一题',
    fullMark: 10,
    referenceAnswer: '',
    presetMarks: [{ points: -2, note: '步骤缺失' }],
  },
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

describe('RubricEditor — 扣分点清空守卫', () => {
  it('清空扣分点输入不上抛 points:0(保留原值)', () => {
    const onChange = vi.fn()
    render(<Wrapper onChange={onChange} />)
    const input = screen.getByLabelText('分值（从满分加减）') as HTMLInputElement
    fireEvent.change(input, { target: { value: '' } })
    const last = onChange.mock.calls.at(-1)?.[0] as RubricQuestion[] | undefined
    if (last) {
      // 缺陷形态: Number('')=0 上抛 → 扣分点变 0
      expect(last[0].presetMarks?.[0]?.points).not.toBe(0)
    }
  })

  it('合法扣分点正常上抛(回归锚)', () => {
    const onChange = vi.fn()
    render(<Wrapper onChange={onChange} />)
    const input = screen.getByLabelText('分值（从满分加减）') as HTMLInputElement
    fireEvent.change(input, { target: { value: '-3' } })
    const last = onChange.mock.calls.at(-1)?.[0] as RubricQuestion[]
    expect(last[0].presetMarks?.[0]?.points).toBe(-3)
  })
})