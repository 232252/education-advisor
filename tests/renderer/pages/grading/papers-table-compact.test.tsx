// =============================================================
// PapersTable 的窄屏排布 (ADR 0024 第 5 条)
// 紧凑布局下每份卷一张卡片: 文件名、学生下拉、卷面识别留痕与候选、状态或得分、操作按钮一行常显;
// 操作是按钮 (btnStyle, 全局给它 40 像素的最小高度) 而不是表里的小字链接。
// 桌面仍是四列的表格。归组 / 候选 / 重改两段式确认 / 复核 / 移除的行为两种布局一致。
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EAAStudent, GradingPaper, GradingTask } from '../../../../src/shared/types'

const state = vi.hoisted(() => ({ compact: false }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => state.compact,
}))
vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFiles: vi.fn() }))

import { PapersTable } from '../../../../src/renderer/pages/Grading/components/PapersTable'

const RUBRIC = [
  { id: 'q-1', title: '第 1 题', fullMark: 10, order: 1 },
  { id: 'q-2', title: '第 2 题', fullMark: 10, order: 2 },
]

function studentOf(name: string): EAAStudent {
  return { name, entity_id: `ent_${name}`, status: 'Active', class_id: 'G7-1' } as unknown as EAAStudent
}

function fileOf(id: string, page: number, pages: number) {
  const name = pages > 1 ? `${id}-${page}.jpg` : `${id}.jpg`
  return { name, storedName: name, mime: 'image/jpeg', bytes: 10 }
}

function paperOf(id: string, pages = 1): GradingPaper {
  return {
    id,
    studentName: null,
    files: Array.from({ length: pages }, (_, i) => fileOf(id, i + 1, pages)),
    uploadedAt: '2026-12-10T04:00:00.000Z',
    status: 'unassigned',
  } as GradingPaper
}

function graded(id: string, studentName: string, pages = 1): GradingPaper {
  return {
    ...paperOf(id, pages),
    studentName,
    status: 'graded',
    ai: {
      questions: [
        { questionId: 'q-1', score: 8 },
        { questionId: 'q-2', score: 10 },
      ],
      totalScore: 18,
      model: { provider: 'p', model: 'm' },
      finishedAt: '',
    },
  } as GradingPaper
}

function pending(id: string, studentName: string): GradingPaper {
  return { ...paperOf(id), studentName, status: 'pending' } as GradingPaper
}

function unassigned(id: string): GradingPaper {
  return {
    ...paperOf(id),
    identity: { name: '赵?', number: '07', candidates: ['赵六', '赵七'], readAt: '' },
  } as GradingPaper
}

function taskOf(status: GradingTask['status'], papers: GradingPaper[]): GradingTask {
  return {
    id: 'task-1',
    name: '单元测试',
    semester: '2026-1',
    status,
    rubric: RUBRIC,
    papers,
    createdAt: '',
    updatedAt: '',
  } as GradingTask
}

function setup(task: GradingTask) {
  const review = task.status === 'review'
  const calls = {
    onReview: vi.fn(),
    onExportMarks: vi.fn(),
    onRegrade: vi.fn(async () => true),
    onRemove: vi.fn(async () => true),
    onAssign: vi.fn(async () => true),
    onIdentify: vi.fn(),
  }
  render(
    <PapersTable
      task={task}
      students={[studentOf('张三'), studentOf('李四'), studentOf('赵六'), studentOf('赵七')]}
      busy={false}
      onImport={vi.fn(async () => true)}
      onAssign={calls.onAssign}
      onRemove={calls.onRemove}
      onReview={review ? calls.onReview : undefined}
      onExportMarks={review ? calls.onExportMarks : undefined}
      onRegrade={review ? calls.onRegrade : undefined}
      onIdentify={task.status === 'draft' ? calls.onIdentify : undefined}
    />,
  )
  return calls
}

const cards = () => screen.queryAllByTestId('grading-paper-card')
const cardAt = (index: number) => cards()[index] as HTMLElement
const reviewTask = () =>
  taskOf('review', [graded('p-1', '张三', 2), graded('p-2', '李四'), unassigned('p-4')])

afterEach(cleanup)

describe('PapersTable — 桌面仍是表格', () => {
  beforeEach(() => {
    state.compact = false
  })

  it('四列的表格, 没有卡片, 操作是小字链接', () => {
    setup(reviewTask())
    const table = screen.getByRole('table')
    expect(table).toBeTruthy()
    expect(within(table).getByText('文件')).toBeTruthy()
    expect(within(table).getByText('学生')).toBeTruthy()
    expect(within(table).getByText('状态')).toBeTruthy()
    expect(cards()).toHaveLength(0)
    expect(screen.getAllByRole('button', { name: '复核' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: '导出痕迹' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: '重改' })).toHaveLength(2)
    // 操作照旧是小字链接: 不是按钮, 悬停有下划线; 复核 / 导出痕迹后面留着行间距
    for (const name of ['复核', '导出痕迹', '重改']) {
      const cls = screen.getAllByRole('button', { name })[0]?.className ?? ''
      expect(cls, name).not.toMatch(/\bea-btn\b/)
      expect(cls, name).toMatch(/\bhover:underline\b/)
    }
    for (const name of ['复核', '导出痕迹']) {
      expect(screen.getAllByRole('button', { name })[0]?.className ?? '', name).toMatch(/\bmr-2\b/)
    }
    expect(screen.getAllByRole('button', { name: '重改' })[0]?.className).toMatch(/\btext-amber-600\b/)
    // 行里有文件名 (多页的带页数)
    expect(within(table).getByText('p-1-1.jpg (2 页)')).toBeTruthy()
    expect(within(table).getByText('p-2.jpg')).toBeTruthy()
    // 候选按钮桌面的留白原样
    expect(screen.getByRole('button', { name: '赵六' }).className).toMatch(/\bpx-1\.5\b/)
  })

  it('重改的两段式在表格里: 确认与取消也是小字链接', () => {
    const calls = setup(reviewTask())
    const row = screen.getByText('p-2.jpg').closest('tr') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: '重改' }))
    expect(within(row).getByText('覆盖上次结果与复核？')).toBeTruthy()
    expect(calls.onRegrade).not.toHaveBeenCalled()
    const confirm = within(row).getByRole('button', { name: '确认' })
    expect(confirm.className).not.toMatch(/\bea-btn\b/)
    expect(confirm.className).toMatch(/\bfont-medium\b/)
    expect(confirm.className).toMatch(/\btext-amber-600\b/)
    const cancel = within(row).getByRole('button', { name: '取消' })
    expect(cancel.className).toMatch(/\btext-gray-400\b/)
    expect(cancel.className).not.toMatch(/\bea-btn\b/)
  })

  it('草稿态: 移除是小字链接', () => {
    setup(taskOf('draft', [pending('p-1', '张三')]))
    const remove = screen.getByRole('button', { name: '移除' })
    expect(remove.className).not.toMatch(/\bea-btn\b/)
    expect(remove.className).toMatch(/\btext-red-500\b/)
    expect(remove.className).toMatch(/\bhover:underline\b/)
  })

  it('工具条的按钮不换行', () => {
    setup(reviewTask())
    const bar = screen.getByRole('button', { name: '导入试卷' }).parentElement as HTMLElement
    expect(bar.className).not.toMatch(/flex-wrap/)
  })
})

describe('PapersTable — 紧凑布局是卡片', () => {
  beforeEach(() => {
    state.compact = true
  })

  it('每份卷一张卡片, 没有表格', () => {
    setup(reviewTask())
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByTestId('grading-paper-cards')).toBeTruthy()
    expect(cards()).toHaveLength(3)
  })

  it('已批的卷: 文件名与页数、学生下拉、得分', () => {
    setup(reviewTask())
    const card = cardAt(0)
    expect(within(card).getByText('p-1-1.jpg (2 页)')).toBeTruthy()
    expect(within(card).getByRole('combobox')).toBeTruthy()
    expect(within(card).getByText('18/20')).toBeTruthy()
  })

  it('操作一行常显, 是按钮不是小字链接', () => {
    setup(reviewTask())
    const card = cardAt(1)
    for (const name of ['复核', '导出痕迹', '重改']) {
      const button = within(card).getByRole('button', { name })
      expect(button.className, name).toMatch(/\bea-btn\b/)
    }
    const actions = within(card).getByTestId('grading-paper-card-actions')
    expect(actions.className).toMatch(/flex-wrap/)
  })

  it('复核 / 导出痕迹调对应回调', () => {
    const calls = setup(reviewTask())
    fireEvent.click(within(cardAt(1)).getByRole('button', { name: '复核' }))
    expect(calls.onReview).toHaveBeenCalledWith('p-2')
    fireEvent.click(within(cardAt(1)).getByRole('button', { name: '导出痕迹' }))
    expect(calls.onExportMarks).toHaveBeenCalledWith('p-2')
  })

  it('重改仍是两段式: 先出确认, 确认后才调', async () => {
    const calls = setup(reviewTask())
    const card = cardAt(0)
    fireEvent.click(within(card).getByRole('button', { name: '重改' }))
    expect(within(card).getByText('覆盖上次结果与复核？')).toBeTruthy()
    expect(calls.onRegrade).not.toHaveBeenCalled()
    fireEvent.click(within(card).getByRole('button', { name: '确认' }))
    await waitFor(() => expect(calls.onRegrade).toHaveBeenCalledWith('p-1'))
  })

  it('未归组的卷: 卷面识别留痕与候选, 点候选就归组; 候选按钮够宽 (触控目标)', () => {
    const calls = setup(reviewTask())
    const card = cardAt(2)
    expect(within(card).getByText('卷面读到：赵?｜编号 07')).toBeTruthy()
    // 紧凑布局下左右留白加宽 (实测两个字的候选只有 34 像素宽); 桌面的 px-1.5 不留在类名里 (两份留白并存时谁生效看样式表顺序)
    const candidate = within(card).getByRole('button', { name: '赵七' })
    expect(candidate.className).toMatch(/\bpx-2\.5\b/)
    expect(candidate.className).not.toMatch(/\bpx-1\.5\b/)
    fireEvent.click(candidate)
    expect(calls.onAssign).toHaveBeenCalledWith('task-1', 'p-4', '赵七')
  })

  it('草稿态: 移除是按钮, 点了就移除; 工具条有「从卷面识别」', async () => {
    const calls = setup(taskOf('draft', [pending('p-1', '张三'), unassigned('p-4')]))
    const remove = within(cardAt(0)).getByRole('button', { name: '移除' })
    expect(remove.className).toMatch(/\bea-btn\b/)
    fireEvent.click(remove)
    await waitFor(() => expect(calls.onRemove).toHaveBeenCalledWith('task-1', 'p-1'))
    expect(screen.getByRole('button', { name: '从卷面识别' })).toBeTruthy()
  })

  it('工具条的按钮能换行', () => {
    setup(reviewTask())
    const bar = screen.getByRole('button', { name: '导入试卷' }).parentElement as HTMLElement
    expect(bar.className).toMatch(/flex-wrap/)
  })
})
