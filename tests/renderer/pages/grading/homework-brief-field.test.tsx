// =============================================================
// HomeworkBriefField — 任务详情页里日常作业的「作业要求」,可以直接改(ADR 0023 留下的那一项)
//
// 契约:
//   - 写过就显示「作业要求：…」,旁边有「修改作业要求」;没写过只显示「添加作业要求」,不留空的「作业要求：」;
//   - 改的时候出现文本框(预填现有的)与保存 / 取消;保存走 onUpdateTask(taskId, { homeworkBrief }),
//     清空后保存传空串(主进程按「没有」处理);
//   - 批改进行中只能看,不能改;考试卷不出这一块。
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HomeworkBriefField } from '../../../../src/renderer/pages/Grading/components/HomeworkBriefField'

function setup(props: Partial<React.ComponentProps<typeof HomeworkBriefField>> = {}) {
  const onUpdateTask = vi.fn(async () => true)
  const view = render(
    <HomeworkBriefField
      taskId="grading-1"
      homework
      brief={undefined}
      grading={false}
      busy={false}
      onUpdateTask={onUpdateTask}
      {...props}
    />,
  )
  return { onUpdateTask, container: view.container }
}

afterEach(cleanup)

describe('HomeworkBriefField', () => {
  it('考试卷不出这一块', () => {
    const { container } = setup({ homework: false, brief: '写了也不显示' })
    expect(container.textContent).toBe('')
  })

  it('写过: 显示「作业要求：…」与「修改作业要求」', () => {
    setup({ brief: '课本第 42 页 1–8 题' })
    expect(screen.getByText('作业要求：课本第 42 页 1–8 题')).toBeTruthy()
    expect(screen.getByRole('button', { name: '修改作业要求' })).toBeTruthy()
  })

  it('没写过: 只有「添加作业要求」,不留空的「作业要求：」', () => {
    setup()
    expect(screen.getByRole('button', { name: '添加作业要求' })).toBeTruthy()
    expect(screen.queryByText(/^作业要求：/)).toBeNull()
  })

  it('改: 文本框预填现有的, 保存后交给 onUpdateTask 并退出编辑', async () => {
    const { onUpdateTask } = setup({ brief: '课本第 42 页 1–8 题' })
    fireEvent.click(screen.getByRole('button', { name: '修改作业要求' }))
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(box.value).toBe('课本第 42 页 1–8 题')
    expect(screen.getByText(/AI 拟定评分标准、写讲评建议时拿它当依据/)).toBeTruthy()
    fireEvent.change(box, { target: { value: '课本第 43 页 1–5 题；计算题要写过程' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(onUpdateTask).toHaveBeenCalledWith('grading-1', {
      homeworkBrief: '课本第 43 页 1–5 题；计算题要写过程',
    })
    // 保存落定之后才退出编辑(不是点了保存就关掉)
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
  })

  it('取消: 不保存, 退出编辑', () => {
    const { onUpdateTask } = setup({ brief: '原来的要求' })
    fireEvent.click(screen.getByRole('button', { name: '修改作业要求' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '改了但不保存' } })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onUpdateTask).not.toHaveBeenCalled()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText('作业要求：原来的要求')).toBeTruthy()
  })

  it('清空后保存: 传空串(主进程按「没有作业要求」处理)', () => {
    const { onUpdateTask } = setup({ brief: '不要了' })
    fireEvent.click(screen.getByRole('button', { name: '修改作业要求' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(onUpdateTask).toHaveBeenCalledWith('grading-1', { homeworkBrief: '' })
  })

  it('保存失败(服务拒绝): 停在编辑状态, 教师改的内容不丢', async () => {
    const { onUpdateTask } = setup({ brief: '原来的要求' })
    onUpdateTask.mockResolvedValueOnce(false)
    fireEvent.click(screen.getByRole('button', { name: '修改作业要求' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '新的要求' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    // 等保存落定(按钮从「保存中」恢复可点), 编辑框还在、内容没丢
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(false),
    )
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('新的要求')
  })

  it('没改动就保存: 不发请求, 直接退出编辑', () => {
    const { onUpdateTask } = setup({ brief: '原样' })
    fireEvent.click(screen.getByRole('button', { name: '修改作业要求' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(onUpdateTask).not.toHaveBeenCalled()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('批改进行中只能看: 没有修改 / 添加按钮, 也不响应点击', () => {
    setup({ brief: '批改中看得见', grading: true })
    expect(screen.getByText('作业要求：批改中看得见')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '修改作业要求' })).toBeNull()
    expect(screen.queryByRole('button', { name: '添加作业要求' })).toBeNull()
    setup({ grading: true })
    expect(screen.queryByRole('button', { name: '添加作业要求' })).toBeNull()
  })

  it('别的操作在进行(busy): 按钮先禁用, 防止与另一次保存抢着写', () => {
    setup({ brief: '要求', busy: true })
    expect((screen.getByRole('button', { name: '修改作业要求' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
