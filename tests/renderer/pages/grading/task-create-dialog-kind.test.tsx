// =============================================================
// TaskCreateDialog — 任务类型(考试卷 / 日常作业)
// 契约:
//   - 默认是考试卷,创建时带 kind=exam;
//   - 切到日常作业: 出现「作业要求」输入与提示,批改模式默认改成快改;
//   - 教师自己选过批改模式后,切类型不再替他改档位;切回考试卷时档位回到标准;
//   - 作业要求去首尾空白后随创建送出。
// =============================================================

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFiles: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: {} }),
}))

import { TaskCreateDialog } from '../../../../src/renderer/pages/Grading/components/TaskCreateDialog'

type Created = Record<string, unknown>

function setup() {
  const onCreate = vi.fn(async (_input: unknown) => true)
  render(
    <TaskCreateDialog
      subjectOptions={[]}
      classOptions={[]}
      saving={false}
      onClose={vi.fn()}
      onCreate={onCreate}
    />,
  )
  return { onCreate }
}

function fillName() {
  fireEvent.change(screen.getByPlaceholderText('如：数学第 3 周周测'), {
    target: { value: '12 月 1 日作业' },
  })
}

const createdInput = (onCreate: { mock: { calls: unknown[][] } }) => onCreate.mock.calls[0]?.[0] as Created

describe('TaskCreateDialog — 任务类型', () => {
  it('默认是考试卷: 创建时带 kind=exam,没有作业要求', () => {
    const { onCreate } = setup()
    fillName()
    fireEvent.click(screen.getByText('创建'))
    expect(createdInput(onCreate)).toMatchObject({ kind: 'exam', gradingStrategy: 'standard' })
    expect(createdInput(onCreate).homeworkBrief).toBeUndefined()
    // 考试卷不出现作业要求输入
    expect(screen.queryByLabelText('作业要求（选填）')).toBeNull()
  })

  it('切到日常作业: 出现作业要求与提示,批改模式默认改成快改', () => {
    const { onCreate } = setup()
    fireEvent.click(screen.getByLabelText('日常作业'))
    expect(screen.getByLabelText('作业要求（选填）')).toBeTruthy()
    expect(screen.getByText(/不用录量规/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('作业要求（选填）'), {
      target: { value: '  课本第 42 页 1–8 题  ' },
    })
    fillName()
    fireEvent.click(screen.getByText('创建'))
    expect(createdInput(onCreate)).toMatchObject({
      kind: 'homework',
      homeworkBrief: '课本第 42 页 1–8 题',
      gradingStrategy: 'fast',
    })
  })

  it('日常作业的量规区说明可以留空', () => {
    setup()
    fireEvent.click(screen.getByLabelText('日常作业'))
    expect(screen.getByText(/留空即可/)).toBeTruthy()
  })

  it('教师自己选过批改模式后,切类型不再替他改档位', () => {
    const { onCreate } = setup()
    // 先在考试卷下手动选「标准」以外的档位,再切到日常作业: 以教师选的为准
    fireEvent.change(screen.getByLabelText('批改模式'), { target: { value: 'dual' } })
    fireEvent.click(screen.getByLabelText('日常作业'))
    fillName()
    fireEvent.click(screen.getByText('创建'))
    expect(createdInput(onCreate)).toMatchObject({ kind: 'homework', gradingStrategy: 'dual' })
  })

  it('切回考试卷: 档位回到标准,作业要求不再随创建送出', () => {
    const { onCreate } = setup()
    fireEvent.click(screen.getByLabelText('日常作业'))
    fireEvent.change(screen.getByLabelText('作业要求（选填）'), {
      target: { value: '练习册第 12 页' },
    })
    fireEvent.click(screen.getByLabelText('考试卷'))
    expect(screen.queryByLabelText('作业要求（选填）')).toBeNull()
    fillName()
    fireEvent.click(screen.getByText('创建'))
    expect(createdInput(onCreate)).toMatchObject({ kind: 'exam', gradingStrategy: 'standard' })
    expect(createdInput(onCreate).homeworkBrief).toBeUndefined()
  })
})

describe('TaskCreateDialog — 排布', () => {
  it('标题与底部按钮固定,只有表单区滚动: 日常作业多一块作业要求,不滚也能看到「创建」', () => {
    setup()
    fireEvent.click(screen.getByLabelText('日常作业'))
    const dialog = screen.getByRole('heading', { name: '新建批改任务' }).parentElement!
    // 滚动区是对话框的直接子元素: 表单在它里面,「取消 / 创建」不在
    const scroller = dialog.querySelector(':scope > .overflow-y-auto')
    expect(scroller).toBeTruthy()
    expect(scroller!.contains(screen.getByLabelText('作业要求（选填）'))).toBe(true)
    expect(scroller!.contains(screen.getByText('创建'))).toBe(false)
    expect(dialog.contains(screen.getByText('创建'))).toBe(true)
    // 对话框自己不滚(整块滚的话,内容一高「创建」就被顶出可视区)
    expect(dialog.className).not.toMatch(/(^|\s)overflow-y-auto(\s|$)/)
  })
})
