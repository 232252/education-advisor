// =============================================================
// batch 45 — ReviewWorkbench 刷新不得清空未保存改分(数据丢失)
// 重置 effect 依赖含 paper 对象身份;批改进度 done→onRefresh→
// setDetail(r.data) 新对象→paper 引用变→scoreEdits/commentEdits 全清空。
// 复核期间同任务任一试卷完成 AI 批改即触发,教师未保存改分静默丢失。
// 契约: 同 paperId 的 task 刷新(新对象身份)不清空未保存编辑态。
// =============================================================

import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { GradingTask } from '../../../../src/shared/types'

vi.mock('../../../../src/renderer/pages/Grading/lib/paper-images', () => ({
  loadPaperImageUrls: vi.fn().mockResolvedValue([]),
}))
vi.mock('../../../../src/renderer/components/print/PaperScanPages', () => ({
  PaperScanPages: () => <div data-testid="scan" />,
}))
vi.mock('../../../../src/renderer/components/SplitPane', () => ({
  SplitPane: ({ children }: { children: [React.ReactNode, React.ReactNode] }) => (
    <div>
      {children[0]}
      {children[1]}
    </div>
  ),
}))

import { ReviewWorkbench } from '../../../../src/renderer/pages/Grading/components/ReviewWorkbench'

function makeTask(): GradingTask {
  return {
    id: 'task-1',
    name: '测试任务',
    rubric: [{ id: 'q-1', order: 1, title: '第一题', fullMark: 10, presetMarks: [] }],
    papers: [
      {
        id: 'paper-1',
        studentName: '张三',
        images: [],
        ai: { questions: [{ questionId: 'q-1', score: 6 }] },
        review: undefined,
      },
    ],
  } as never
}

function setup(task: GradingTask) {
  return render(
    <ReviewWorkbench
      task={task}
      paperId="paper-1"
      reviewablePapers={task.papers}
      onClose={() => {}}
      onNavigate={() => {}}
      onSaveReview={vi.fn().mockResolvedValue(true)}
    />,
  )
}

describe('ReviewWorkbench — 刷新保留未保存改分', () => {
  it('同 paperId 的 task 刷新(新对象)不清空教师改分', async () => {
    const task = makeTask()
    const { rerender } = setup(task)
    const input = screen.getByLabelText('改分') as HTMLInputElement
    await act(async () => {
      fireEvent.change(input, { target: { value: '8' } })
    })
    expect(input.value).toBe('8')

    // 模拟 onRefresh: 同 id 深拷贝新对象(paper 引用变)
    const refreshed = JSON.parse(JSON.stringify(task)) as GradingTask
    await act(async () => {
      rerender(
        <ReviewWorkbench
          task={refreshed}
          paperId="paper-1"
          reviewablePapers={refreshed.papers}
          onClose={() => {}}
          onNavigate={() => {}}
          onSaveReview={vi.fn().mockResolvedValue(true)}
        />,
      )
    })

    // 未保存改分不得被刷新清空
    expect((screen.getByLabelText('改分') as HTMLInputElement).value).toBe('8')
  })
})