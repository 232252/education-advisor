// =============================================================
// TaskCreateDialog 的窄屏排布 (ADR 0024 第 2 条)
// 紧凑布局下新建任务进全屏抽屉 (Sheet): 标题栏带返回、只有表单区滚动、「取消 / 创建」固定在底部;
// 班级 / 科目 / 批改口径 / 批改模式各占一整行 (两列排时下拉的文字被截、说明挤成窄条)。
// 桌面仍是居中弹层, 六个字段两列排。
// =============================================================

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ compact: false }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => state.compact,
}))
vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFiles: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: {} }),
}))

import { TaskCreateDialog } from '../../../../src/renderer/pages/Grading/components/TaskCreateDialog'

function setup() {
  const onClose = vi.fn()
  const onCreate = vi.fn(async (_input: unknown) => true)
  render(
    <TaskCreateDialog
      subjectOptions={[{ id: 's1', name: '数学' }]}
      classOptions={[{ classId: 'c1', name: '九班' }]}
      saving={false}
      onClose={onClose}
      onCreate={onCreate}
    />,
  )
  return { onClose, onCreate }
}

/** 标签以这段文字开头的控件 (「学期 *」这类带星号的也算) */
const control = (labelStart: string) => screen.getByLabelText(new RegExp(`^${labelStart}`))

/** 控件所在的网格单元 (字段两列排的那个网格的直接子元素) */
function gridCell(labelStart: string): HTMLElement {
  const grid = control(labelStart).closest('.grid') as HTMLElement
  return [...grid.children].find((child) => child.contains(control(labelStart))) as HTMLElement
}

const hasCenteredBackdrop = () =>
  [...document.querySelectorAll('div')].some((el) => el.className.includes('bg-black/40'))

describe('TaskCreateDialog — 桌面仍是居中弹层', () => {
  beforeEach(() => {
    state.compact = false
  })

  it('不走抽屉, 六个字段两列排', () => {
    setup()
    expect(screen.queryByTestId('grading-create-sheet')).toBeNull()
    expect(screen.getByRole('heading', { name: '新建批改任务' })).toBeTruthy()
    expect(hasCenteredBackdrop()).toBe(true)
    const grid = control('学期').closest('.grid') as HTMLElement
    expect(grid.className).toMatch(/grid-cols-2/)
    expect(grid.className).not.toMatch(/grid-cols-1\b/)
    for (const label of ['学期', '考试日期', '班级', '科目', '批改口径', '批改模式']) {
      expect(gridCell(label).className, label).not.toMatch(/col-span-2/)
    }
  })
})

describe('TaskCreateDialog — 紧凑布局进全屏抽屉', () => {
  beforeEach(() => {
    state.compact = true
  })

  it('渲染在抽屉里, 没有居中弹层的遮罩', () => {
    setup()
    const sheet = screen.getByTestId('grading-create-sheet')
    expect(sheet.getAttribute('role')).toBe('dialog')
    expect(sheet.getAttribute('aria-label')).toBe('新建批改任务')
    expect(hasCenteredBackdrop()).toBe(false)
  })

  it('只有表单区滚动, 「取消 / 创建」固定在底部', () => {
    setup()
    const sheet = screen.getByTestId('grading-create-sheet')
    const scroller = sheet.querySelector('.overflow-y-auto') as HTMLElement
    expect(scroller).toBeTruthy()
    expect(scroller.contains(control('任务名称'))).toBe(true)
    expect(scroller.contains(screen.getByText('创建'))).toBe(false)
    expect(sheet.contains(screen.getByText('创建'))).toBe(true)
    expect(sheet.contains(screen.getByText('取消'))).toBe(true)
  })

  it('班级、科目、批改口径、批改模式各占一整行; 学期与日期并排', () => {
    setup()
    for (const label of ['班级', '科目', '批改口径', '批改模式']) {
      expect(gridCell(label).className, label).toMatch(/col-span-2/)
    }
    for (const label of ['学期', '考试日期']) {
      expect(gridCell(label).className, label).not.toMatch(/col-span-2/)
    }
    // 从上到下: 学期、日期、班级、科目、批改口径、批改模式
    const labels = ['学期', '考试日期', '班级', '科目', '批改口径', '批改模式']
    for (let i = 1; i < labels.length; i += 1) {
      const before = control(labels[i - 1] as string)
      const after = control(labels[i] as string)
      expect(
        (before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        `${labels[i - 1]} 在 ${labels[i]} 前`,
      ).toBe(true)
    }
  })

  it('抽屉标题栏的返回键关掉它', () => {
    const { onClose } = setup()
    fireEvent.click(screen.getByTestId('sheet-back'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('按 Esc 关掉它', () => {
    const { onClose } = setup()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('填好名称点「创建」: 送出创建, 创建成功后关闭', async () => {
    const { onClose, onCreate } = setup()
    fireEvent.change(control('任务名称'), { target: { value: '12 月 1 日作业' } })
    fireEvent.click(screen.getByText('创建'))
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({ name: '12 月 1 日作业' })
    // 关闭要等创建的 promise 落定
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
})
