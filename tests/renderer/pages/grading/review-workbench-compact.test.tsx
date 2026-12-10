// =============================================================
// ReviewWorkbench 的窄屏排布 (ADR 0024 第 6 条)
// 紧凑布局下单栏: 卷面在上 (缩小 / 放大 / 适应宽度, 多页时一次只看一页, 可放大到占满),
// 逐题给分在下, 底部固定一条 (生效总分 + 保存复核 + 保存并下一份)。
// 「保存复核」与桌面一致 (存了回到详情); 「保存并下一份」存了直接进下一份, 最后一份没有这个按钮。
// 桌面仍是左右分栏。
// =============================================================

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GradingPaper, GradingTask } from '../../../../src/shared/types'

const state = vi.hoisted(() => ({ compact: false, imageUrls: ['data:a', 'data:b'] }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => state.compact,
}))
vi.mock('../../../../src/renderer/pages/Grading/lib/paper-images', () => ({
  // 页数跟着卷走: 这份卷有几个文件就回几张图
  loadPaperImageUrls: vi.fn(async (_taskId: string, paper: { files: unknown[] }) =>
    state.imageUrls.slice(0, paper.files.length),
  ),
}))
// 替身要能数页数、能看批注: 真组件是一页一个 <img>, 批注按页下标落在图上
vi.mock('../../../../src/renderer/components/print/PaperScanPages', () => ({
  PaperScanPages: ({
    imageUrls,
    overlays,
  }: {
    imageUrls: string[]
    overlays: Array<{ questionId: string; page: number }>
  }) => (
    <div data-testid="scan">
      {imageUrls.map((url) => (
        <img key={url} alt="" src={url} />
      ))}
      {overlays.map((o) => (
        <span key={o.questionId} data-testid="overlay" data-question={o.questionId} data-page={o.page} />
      ))}
    </div>
  ),
}))
vi.mock('../../../../src/renderer/components/SplitPane', () => ({
  SplitPane: ({ children }: { children: [React.ReactNode, React.ReactNode] }) => (
    <div data-testid="split-pane-stub">
      {children[0]}
      {children[1]}
    </div>
  ),
}))

import { ReviewWorkbench } from '../../../../src/renderer/pages/Grading/components/ReviewWorkbench'

function paperOf(id: string, studentName: string, pages: number): GradingPaper {
  return {
    id,
    studentName,
    files: Array.from({ length: pages }, (_, i) => ({
      name: `${id}-${i + 1}.jpg`,
      storedName: `${id}-${i + 1}.jpg`,
      mime: 'image/jpeg',
      bytes: 10,
    })),
    uploadedAt: '',
    status: 'graded',
    ai: {
      questions: [
        // 第一题的作答框在第一页, 第二题在第二页 (卷面批注跟着作答框所在页走)
        { questionId: 'q-1', score: 6, box: { page: 0, x: 0.1, y: 0.1, w: 0.3, h: 0.2 } },
        { questionId: 'q-2', score: 8, box: { page: 1, x: 0.1, y: 0.5, w: 0.3, h: 0.2 } },
      ],
      totalScore: 14,
      model: { provider: 'p', model: 'm' },
      finishedAt: '',
    },
  } as GradingPaper
}

function taskOf(): GradingTask {
  return {
    id: 'task-1',
    name: '测试任务',
    rubric: [
      {
        id: 'q-1',
        order: 1,
        title: '第一题',
        fullMark: 10,
        presetMarks: [{ points: -3, note: '公式写错' }],
      },
      { id: 'q-2', order: 2, title: '第二题', fullMark: 10, presetMarks: [] },
    ],
    papers: [paperOf('paper-1', '张三', 2), paperOf('paper-2', '李四', 1), paperOf('paper-3', '王五', 1)],
    createdAt: '',
    updatedAt: '',
  } as GradingTask
}

function setup(paperId = 'paper-1', saveResult = true) {
  const onSaveReview = vi.fn(async () => saveResult)
  const onNavigate = vi.fn()
  const onClose = vi.fn()
  const onPrintMarks = vi.fn()
  const task = taskOf()
  const view = (props: { paperId: string }) => (
    <ReviewWorkbench
      task={task}
      paperId={props.paperId}
      reviewablePapers={task.papers}
      onClose={onClose}
      onNavigate={onNavigate}
      onSaveReview={onSaveReview}
      onPrintMarks={onPrintMarks}
    />
  )
  const rendered = render(view({ paperId }))
  return { onSaveReview, onNavigate, onClose, onPrintMarks, view, rendered }
}

const scanPane = () => screen.getByTestId('review-scan-pane')
const bottomBar = () => screen.getByTestId('review-bottom-bar')
const precedes = (a: Element, b: Element) =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
/** 等卷面图加载出来 (loadPaperImageUrls 是异步的) */
async function scanReady() {
  await waitFor(() => expect(scanImages()).toBe(1))
}
/** 卷面图的数量: 多页时一次只看一页 */
const scanImages = () => scanPane().querySelectorAll('img').length

afterEach(cleanup)

describe('ReviewWorkbench — 桌面仍是左右分栏', () => {
  beforeEach(() => {
    state.compact = false
  })

  it('走分栏, 没有单栏才有的工具条与底栏', () => {
    setup()
    expect(screen.getByTestId('split-pane-stub')).toBeTruthy()
    expect(screen.queryByTestId('review-scan-pane')).toBeNull()
    expect(screen.queryByTestId('review-bottom-bar')).toBeNull()
    expect(screen.queryByRole('button', { name: '保存并下一份' })).toBeNull()
    expect(screen.getByRole('button', { name: '保存复核' })).toBeTruthy()
  })
})

describe('ReviewWorkbench — 紧凑布局单栏', () => {
  beforeEach(() => {
    state.compact = true
  })

  it('不走分栏; 卷面在上、逐题在下、底栏在最下面', async () => {
    setup()
    expect(screen.queryByTestId('split-pane-stub')).toBeNull()
    const score = screen.getAllByLabelText('改分')[0] as Element
    expect(precedes(scanPane(), score)).toBe(true)
    expect(precedes(score, bottomBar())).toBe(true)
  })

  it('标题里的份数不被挤掉: 姓名与「第 1 份 / 共 3 份」都在, 导航按钮另起一行', () => {
    setup()
    const title = screen.getByRole('heading')
    expect(title.textContent).toContain('张三')
    expect(title.textContent).toContain('第 1 份 / 共 3 份')
    // 挤掉份数的是同一行里的「上一份 / 下一份 / 导出痕迹」
    const row = title.parentElement as HTMLElement
    expect(row.contains(screen.getByRole('button', { name: '返回' }))).toBe(true)
    for (const name of ['上一份', '下一份', '导出痕迹']) {
      expect(row.contains(screen.getByRole('button', { name })), name).toBe(false)
    }
  })

  it('底栏: 生效总分、保存复核、保存并下一份', () => {
    setup()
    expect(within(bottomBar()).getByText(/生效总分/)).toBeTruthy()
    expect(within(bottomBar()).getByText('14/20')).toBeTruthy()
    expect(within(bottomBar()).getByRole('button', { name: '保存复核' })).toBeTruthy()
    expect(within(bottomBar()).getByRole('button', { name: '保存并下一份' })).toBeTruthy()
  })

  it('最后一份没有「保存并下一份」', () => {
    setup('paper-3')
    expect(within(bottomBar()).queryByRole('button', { name: '保存并下一份' })).toBeNull()
    expect(within(bottomBar()).getByRole('button', { name: '保存复核' })).toBeTruthy()
  })

  it('「保存并下一份」: 存了当前这份, 直接进下一份, 不关闭', async () => {
    const { onSaveReview, onNavigate, onClose } = setup()
    fireEvent.change(screen.getAllByLabelText('改分')[0] as Element, { target: { value: '9' } })
    await act(async () => {
      fireEvent.click(within(bottomBar()).getByRole('button', { name: '保存并下一份' }))
    })
    expect(onSaveReview).toHaveBeenCalledWith('task-1', 'paper-1', {
      questions: { 'q-1': { score: 9 } },
      overallComment: undefined,
      reviewedAt: '',
    })
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith('paper-2'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('没存成就不进下一份', async () => {
    const { onNavigate, onClose } = setup('paper-1', false)
    await act(async () => {
      fireEvent.click(within(bottomBar()).getByRole('button', { name: '保存并下一份' }))
    })
    expect(onNavigate).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('「保存复核」照旧: 存了回到详情', async () => {
    const { onSaveReview, onNavigate, onClose } = setup()
    await act(async () => {
      fireEvent.click(within(bottomBar()).getByRole('button', { name: '保存复核' }))
    })
    expect(onSaveReview).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('缩放: 放大到 150%, 适应宽度回到 100%', async () => {
    setup()
    await scanReady()
    const toolbar = screen.getByTestId('review-scan-toolbar')
    expect(within(toolbar).getByText('100%')).toBeTruthy()
    const zoomed = () => scanPane().firstElementChild as HTMLElement
    expect(zoomed().style.width).toBe('100%')
    fireEvent.click(within(toolbar).getByRole('button', { name: '放大' }))
    expect(within(toolbar).getByText('150%')).toBeTruthy()
    expect(zoomed().style.width).toBe('150%')
    fireEvent.click(within(toolbar).getByRole('button', { name: '缩小' }))
    expect(within(toolbar).getByText('100%')).toBeTruthy()
    fireEvent.click(within(toolbar).getByRole('button', { name: '放大' }))
    fireEvent.click(within(toolbar).getByRole('button', { name: '放大' }))
    expect(within(toolbar).getByText('200%')).toBeTruthy()
    fireEvent.click(within(toolbar).getByRole('button', { name: '适应宽度' }))
    expect(within(toolbar).getByText('100%')).toBeTruthy()
  })

  it('翻页: 多页的卷一次只看一页, 到头了按钮不能用', async () => {
    setup()
    await scanReady()
    const toolbar = screen.getByTestId('review-scan-toolbar')
    expect(scanImages()).toBe(1)
    expect(within(toolbar).getByText('第 1/2 页')).toBeTruthy()
    expect(within(toolbar).getByRole('button', { name: '上一页' })).toHaveProperty('disabled', true)
    fireEvent.click(within(toolbar).getByRole('button', { name: '下一页' }))
    expect(within(toolbar).getByText('第 2/2 页')).toBeTruthy()
    expect((scanPane().querySelector('img') as HTMLImageElement).getAttribute('src')).toBe('data:b')
    expect(within(toolbar).getByRole('button', { name: '上一页' })).toHaveProperty('disabled', false)
    expect(within(toolbar).getByRole('button', { name: '下一页' })).toHaveProperty('disabled', true)
  })

  it('只有一页的卷不出翻页按钮', async () => {
    setup('paper-2')
    await scanReady()
    const toolbar = screen.getByTestId('review-scan-toolbar')
    expect(within(toolbar).queryByRole('button', { name: '上一页' })).toBeNull()
    expect(within(toolbar).queryByRole('button', { name: '下一页' })).toBeNull()
  })

  it('翻页后批注跟着换页: 只留这一页的, 页下标改成这一页的图', async () => {
    setup()
    await scanReady()
    const toolbar = screen.getByTestId('review-scan-toolbar')
    // 卷面上现在有哪些题的批注、落在第几页 (题目@页下标)
    const overlays = () =>
      [
        ...scanPane().querySelectorAll<HTMLElement>('[data-testid="overlay"]'),
      ].map((el) => `${el.dataset.question}@${el.dataset.page}`)
    expect(overlays()).toEqual(['q-1@0'])
    fireEvent.click(within(toolbar).getByRole('button', { name: '下一页' }))
    expect(overlays()).toEqual(['q-2@0'])
    fireEvent.click(within(toolbar).getByRole('button', { name: '上一页' }))
    expect(overlays()).toEqual(['q-1@0'])
  })

  it('卷面放大后占满剩下的高度, 不再是固定的 46%', () => {
    setup()
    const block = () => screen.getByTestId('review-scan-toolbar').parentElement as HTMLElement
    expect(block().style.height).toBe('46%')
    expect(block().className).toMatch(/\bshrink-0\b/)
    expect(block().className).not.toMatch(/\bflex-1\b/)
    fireEvent.click(within(screen.getByTestId('review-scan-toolbar')).getByRole('button', { name: '卷面放大' }))
    expect(block().className).toMatch(/\bflex-1\b/)
    expect(block().className).not.toMatch(/\bshrink-0\b/)
    expect(block().style.height).toBe('')
    fireEvent.click(within(screen.getByTestId('review-scan-toolbar')).getByRole('button', { name: '回到给分' }))
    expect(block().style.height).toBe('46%')
  })

  it('卷面放大: 只看卷面; 再点回到给分', () => {
    setup()
    const toolbar = screen.getByTestId('review-scan-toolbar')
    expect(screen.getAllByLabelText('改分')).toHaveLength(2)
    fireEvent.click(within(toolbar).getByRole('button', { name: '卷面放大' }))
    expect(screen.queryAllByLabelText('改分')).toHaveLength(0)
    expect(screen.queryByTestId('review-bottom-bar')).toBeNull()
    expect(scanPane()).toBeTruthy()
    fireEvent.click(within(toolbar).getByRole('button', { name: '回到给分' }))
    expect(screen.getAllByLabelText('改分')).toHaveLength(2)
    expect(screen.getByTestId('review-bottom-bar')).toBeTruthy()
  })

  it('换一份卷时缩放与页码复位', async () => {
    const { view, rendered } = setup()
    await scanReady()
    const toolbar = () => screen.getByTestId('review-scan-toolbar')
    fireEvent.click(within(toolbar()).getByRole('button', { name: '放大' }))
    fireEvent.click(within(toolbar()).getByRole('button', { name: '下一页' }))
    // onNavigate 由父组件换成下一份 (paperId 变)
    rendered.rerender(view({ paperId: 'paper-2' }))
    expect(within(toolbar()).getByText('100%')).toBeTruthy()
    expect(screen.getByRole('heading').textContent).toContain('李四')
  })
})

// =============================================================
// 点按区域 (ADR 0015: 紧凑布局下按钮不低于 40 像素)。
// 这些按钮不走默认留白, 在 390 宽的真实窗口里量过: 返回键 30 宽、缩小 / 放大 24 宽、
// 评分点按钮 20 高 —— 手指点不准。高度由 ea-btn 兜底, 宽度要自己给; 评分点按钮不是 ea-btn。
// jsdom 量不了尺寸, 只能钉类名; 桌面那一支的类名不变也钉着。
// =============================================================
describe('ReviewWorkbench — 紧凑布局下的点按区域', () => {
  const cls = (name: string) => screen.getByRole('button', { name }).className
  const GLYPH_BUTTONS = ['返回', '缩小', '放大', '上一页', '下一页']

  it('返回键、缩小、放大、翻页都不窄于 40 像素', async () => {
    state.compact = true
    setup()
    await scanReady()
    for (const name of GLYPH_BUTTONS) {
      expect(cls(name), name).toMatch(/\bmin-w-10\b/)
    }
  })

  it('评分点按钮高不低于 40 像素', () => {
    state.compact = true
    setup()
    expect(cls('-3 公式写错')).toMatch(/\bmin-h-10\b/)
  })

  it('改分框与评语框上下各占一行 (并排时改分框只有 96 像素, 占位文字被截成「改分（」)', () => {
    state.compact = true
    setup()
    const score = screen.getAllByLabelText('改分')[0] as HTMLElement
    const comment = score.nextElementSibling as HTMLElement
    expect(comment.getAttribute('placeholder')).toBe('评语（可选）')
    expect(score.parentElement?.className).toMatch(/\bflex-col\b/)
    expect(score.className).toMatch(/\bw-full\b/)
    expect(score.className).not.toMatch(/\bw-24\b/)
    expect(comment.className).toMatch(/\bw-full\b/)
    expect(comment.className).not.toMatch(/\bflex-1\b/)
  })

  it('桌面: 这些类名都不加', () => {
    state.compact = false
    setup()
    expect(cls('返回')).not.toMatch(/\bmin-w-10\b/)
    expect(cls('-3 公式写错')).not.toMatch(/\bmin-h-10\b/)
    const score = screen.getAllByLabelText('改分')[0] as HTMLElement
    const comment = score.nextElementSibling as HTMLElement
    expect(score.parentElement?.className).not.toMatch(/\bflex-col\b/)
    expect(score.className).toMatch(/\bw-24\b/)
    expect(score.className).not.toMatch(/\bw-full\b/)
    expect(comment.className).toMatch(/\bflex-1\b/)
    expect(comment.className).not.toMatch(/\bw-full\b/)
  })

  // 英文界面 390 宽的真实窗口里: 「Save review」「Save & next」都被折成两行
  it('底栏两个按钮的标签不折行, 也不被挤窄', () => {
    state.compact = true
    setup()
    for (const name of ['保存复核', '保存并下一份']) {
      expect(cls(name), name).toMatch(/\bwhitespace-nowrap\b/)
      expect(cls(name), name).toMatch(/\bshrink-0\b/)
    }
  })

  it('桌面: 底栏的「保存复核」不带这几个类名', () => {
    state.compact = false
    setup()
    expect(cls('保存复核')).not.toMatch(/\bwhitespace-nowrap\b/)
    expect(cls('保存复核')).not.toMatch(/\bshrink-0\b/)
  })
})
