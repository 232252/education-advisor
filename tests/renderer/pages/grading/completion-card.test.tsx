// =============================================================
// CompletionCard — 批完汇报卡
// 契约:
//   - 没有要处理的卷、也没有结果摘要时不出现(批改中 / 全都批好的日常作业);
//   - 这一次被拦下没发布 → 「先不发布」; 没有汇报(换页回来)只按任务本身说;
//   - 清单逐行列出, 按钮「去试卷表处理」点了就跳; 没有要处理的卷就没有按钮;
//   - 考试卷带 AI 写的结果摘要; 日常作业不重复讲评建议。
// =============================================================

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { GradingCompletedEvent, GradingPaper, GradingTask } from '@shared/types'
import { CompletionCard } from '../../../../src/renderer/pages/Grading/components/CompletionCard'

function paper(id: string, extra: Partial<GradingPaper> = {}): GradingPaper {
  return {
    id,
    studentName: '张三',
    files: [{ name: `${id}.jpg`, storedName: `${id}.jpg`, mime: 'image/jpeg', bytes: 1 }],
    uploadedAt: '',
    status: 'graded',
    ...extra,
  } as GradingPaper
}

function task(papers: GradingPaper[], extra: Partial<GradingTask> = {}): GradingTask {
  return { id: 't1', name: '九班专题', semester: 's', status: 'review', rubric: [], papers, createdAt: '', updatedAt: '', ...extra } as GradingTask
}

const unrecognized = paper('p-9', {
  studentName: null,
  status: 'unassigned',
  identity: { name: '张五', number: '12', candidates: ['张三', '张四'], readAt: '' },
})

const HELD: GradingCompletedEvent = {
  taskId: 't1',
  taskName: '九班专题',
  kind: 'exam',
  status: 'review',
  gradedCount: 2,
  failedCount: 1,
  aborted: false,
  published: false,
  heldBack: true,
  attention: { unrecognized: [], failed: 1, lowConfidence: 0, disputed: 0, total: 1 },
}

const DONE: GradingCompletedEvent = {
  ...HELD,
  heldBack: false,
  failedCount: 0,
  attention: { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 },
}

describe('CompletionCard', () => {
  it('没有要处理的卷、也没有结果摘要时不出现', () => {
    const { container } = render(
      <CompletionCard task={task([paper('p-1')], { status: 'grading' })} onJumpToPapers={vi.fn()} />,
    )
    expect(container.innerHTML).toBe('')
    // 日常作业全都批好: 讲评建议在作业汇总卡里, 这里不重复出现
    const homework = render(
      <CompletionCard
        task={task([paper('p-1')], { kind: 'homework', homeworkNotes: '第 1 题要多讲。' })}
        onJumpToPapers={vi.fn()}
      />,
    )
    expect(homework.container.innerHTML).toBe('')
  })

  // 真实窗口走查照出来的: 刚手动导入 3 份、还没批的草稿任务, 顶上挂着「批完了: 有 3 份需要你看」——
  // 没认出的卷在批之前是常态, 不是「批完了」的证据
  it('还没批过的任务(草稿 / 就绪)里有没认出的卷, 也不出现汇报卡', () => {
    for (const status of ['draft', 'ready'] as const) {
      const { container } = render(
        <CompletionCard task={task([unrecognized], { status })} onJumpToPapers={vi.fn()} />,
      )
      expect(container.innerHTML).toBe('')
    }
  })

  it('批改进行中不出现, 哪怕已经有失败的卷', () => {
    const { container } = render(
      <CompletionCard
        task={task([paper('p-1'), paper('p-2', { status: 'failed' })], { status: 'grading' })}
        completion={HELD}
        onJumpToPapers={vi.fn()}
      />,
    )
    expect(container.innerHTML).toBe('')
  })

  it('这一次没能开始批改(汇报带原因, 任务回到就绪): 说没能开始与原因, 不说批完了', () => {
    const { container } = render(
      <CompletionCard
        task={task([unrecognized], { status: 'ready' })}
        completion={{ ...DONE, status: 'ready', gradedCount: 0, error: '拟定输出不是有效 JSON' }}
        onJumpToPapers={vi.fn()}
      />,
    )
    expect(screen.getByText('批改没能开始')).toBeTruthy()
    expect(screen.getByText('拟定输出不是有效 JSON')).toBeTruthy()
    expect(container.textContent).not.toContain('批完了')
  })

  it('这一次被中止: 说已中止、已批几份, 不说批完了', () => {
    render(
      <CompletionCard
        task={task([paper('p-1'), paper('p-2', { status: 'pending' })])}
        completion={{ ...DONE, aborted: true, gradedCount: 1 }}
        onJumpToPapers={vi.fn()}
      />,
    )
    expect(screen.getByText('批改已中止：已批 1 份')).toBeTruthy()
    expect(screen.queryByText(/批完了/)).toBeNull()
  })

  it('这一次一份都没批出来(全失败): 说没有批出结果, 清单里带失败的份数', () => {
    render(
      <CompletionCard
        task={task([paper('p-1', { status: 'failed' }), paper('p-2', { status: 'failed' })])}
        completion={{
          ...DONE,
          gradedCount: 0,
          failedCount: 2,
          attention: { unrecognized: [], failed: 2, lowConfidence: 0, disputed: 0, total: 2 },
        }}
        onJumpToPapers={vi.fn()}
      />,
    )
    expect(screen.getByText('没有批出结果')).toBeTruthy()
    expect(screen.getByText('2 份批改失败：可以点「重试失败试卷」')).toBeTruthy()
    expect(screen.queryByText(/批完了/)).toBeNull()
  })

  it('这一次的汇报到了、全都批好: 出现并说批完了, 等你复核(换页回来没有汇报时才不出)', () => {
    const { unmount } = render(
      <CompletionCard task={task([paper('p-1')])} completion={DONE} onJumpToPapers={vi.fn()} />,
    )
    expect(screen.getByText('批完了，全部批好，等你复核')).toBeTruthy()
    unmount()
    const { container } = render(<CompletionCard task={task([paper('p-1')])} onJumpToPapers={vi.fn()} />)
    expect(container.innerHTML).toBe('')
  })

  it('被拦下没发布: 说先不发布, 逐行列出要处理的卷, 点按钮跳到试卷表', () => {
    const onJumpToPapers = vi.fn()
    render(
      <CompletionCard
        task={task([paper('p-1'), paper('p-2', { status: 'failed' }), unrecognized])}
        completion={HELD}
        onJumpToPapers={onJumpToPapers}
      />,
    )
    expect(screen.getByText('批完了：有 2 份需要你看，先不发布')).toBeTruthy()
    expect(
      screen.getByText('没认出的卷：卷面写着「张五」，编号 12，名单里可能是：张三、张四'),
    ).toBeTruthy()
    expect(screen.getByText('1 份批改失败：可以点「重试失败试卷」')).toBeTruthy()
    fireEvent.click(screen.getByTestId('grading-completion-jump'))
    expect(onJumpToPapers).toHaveBeenCalledTimes(1)
  })

  it('没有这一次的汇报(换页回来): 只按任务本身说, 不提「先不发布」', () => {
    render(<CompletionCard task={task([unrecognized])} onJumpToPapers={vi.fn()} />)
    expect(screen.getByText('批完了：有 1 份需要你看')).toBeTruthy()
  })

  it('已发布: 成功语气, 带 AI 写的结果摘要, 没有跳转按钮', () => {
    render(
      <CompletionCard
        task={task([paper('p-1')], { status: 'published', completionSummary: '整体不错,平均 17.3 分。' })}
        completion={{ ...HELD, published: true, heldBack: false, attention: { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 } }}
        onJumpToPapers={vi.fn()}
      />,
    )
    expect(screen.getByText('批完了，成绩已发布')).toBeTruthy()
    expect(screen.getByText('整体不错,平均 17.3 分。')).toBeTruthy()
    expect(screen.queryByTestId('grading-completion-jump')).toBeNull()
  })

  // 换页回来 / 重启之后没有这一次的汇报: 已发布、没有要处理的卷、只剩一段结果摘要 —— 卡照出, 摘要不能跟着汇报一起没了
  it('没有这一次的汇报、只有结果摘要时也出汇报卡', () => {
    render(
      <CompletionCard
        task={task([paper('p-1')], { status: 'published', completionSummary: '整体不错,平均 17.3 分。' })}
        onJumpToPapers={vi.fn()}
      />,
    )
    expect(screen.getByText('批完了，成绩已发布')).toBeTruthy()
    expect(screen.getByText('整体不错,平均 17.3 分。')).toBeTruthy()
  })

  it('日常作业有要处理的卷: 出现清单, 但不带讲评建议; 任务上即使留着结果摘要也不显示', () => {
    render(
      <CompletionCard
        task={task([paper('p-1'), unrecognized], { kind: 'homework', homeworkNotes: '第 1 题要多讲。', completionSummary: '不该出现的一段话。' })}
        onJumpToPapers={vi.fn()}
      />,
    )
    expect(screen.getByText('批完了：有 1 份需要你看')).toBeTruthy()
    expect(screen.queryByText('第 1 题要多讲。')).toBeNull()
    expect(screen.queryByText('不该出现的一段话。')).toBeNull()
  })
})
