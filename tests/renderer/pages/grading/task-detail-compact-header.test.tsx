// =============================================================
// TaskDetail 头部的窄屏排布 (ADR 0024 第 4 条)
// 紧凑布局下操作分主次: 主操作 (标记就绪 / 开始批改 / 中止 / 复核 / 发布成绩…) 留在头部,
// 次操作与删除 (退回草稿 / 导出批阅痕迹 / 打印顺序 / 导出成绩汇总 / 撤回发布 / 删除任务)
// 收进「更多操作」, 点开才显示。删除任务的两段式确认不变。
// 桌面布局: 所有操作照旧全在头部, 顺序不变。
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EAAStudent, GradingTask } from '../../../../src/shared/types'

const state = vi.hoisted(() => ({ compact: false }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => state.compact,
}))
vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFiles: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => {
  // 没用到的 grading 方法一律回成功的空信封(详情页只在按钮点下去时才调)
  const grading = {
    onProgress: () => () => {},
    readPaperFile: async () => ({ success: true, data: { mime: 'image/jpeg', base64: '' } }),
  }
  return {
    getAPI: () => ({
      grading: new Proxy(grading, {
        get: (target, prop: string) =>
          prop in target ? target[prop as keyof typeof target] : async () => ({ success: true }),
      }),
    }),
  }
})

import { TaskDetail } from '../../../../src/renderer/pages/Grading/components/TaskDetail'

const RUBRIC = [
  { id: 'q-1', title: '第 1 题', fullMark: 10, order: 1, referenceAnswer: '答案 42' },
  { id: 'q-2', title: '第 2 题', fullMark: 10, order: 2 },
]

function studentOf(name: string): EAAStudent {
  return {
    name,
    entity_id: `ent_${name}`,
    status: 'Active',
    class_id: 'G7-1',
  } as unknown as EAAStudent
}

function paperOf(id: string, studentName: string | null, graded: boolean) {
  const paper = {
    id,
    studentName,
    files: [{ name: `${id}.jpg`, storedName: `${id}.jpg`, mime: 'image/jpeg', bytes: 10 }],
    uploadedAt: '2026-12-01T00:00:00.000Z',
    status: graded ? 'graded' : 'pending',
  } as GradingTask['papers'][number]
  if (graded) {
    paper.ai = {
      questions: [
        { questionId: 'q-1', score: 8 },
        { questionId: 'q-2', score: 10 },
      ],
      totalScore: 18,
      model: { provider: 'p', model: 'm' },
      finishedAt: '',
    }
  }
  return paper
}

function taskOf(overrides: Partial<GradingTask> = {}): GradingTask {
  return {
    id: 'grading-1',
    name: '期中卷',
    semester: '2026-秋',
    status: 'review',
    rubric: RUBRIC,
    papers: [paperOf('paper-1', '张三', true), paperOf('paper-2', '李四', true)],
    createdAt: '',
    updatedAt: '',
    ...overrides,
  } as GradingTask
}

function setup(task: GradingTask) {
  const onDeleteTask = vi.fn(async (_taskId: string) => true)
  const onPublish = vi.fn(async () => true)
  const onClose = vi.fn()
  const noop = vi.fn(async () => true)
  render(
    <TaskDetail
      task={task}
      students={[studentOf('张三'), studentOf('李四')]}
      subjectNameById={new Map()}
      busy={false}
      onClose={onClose}
      onUpdateTask={noop}
      onDeleteTask={onDeleteTask}
      onSetStatus={noop}
      onImportPapers={noop}
      onAssignPaper={noop}
      onRemovePaper={noop}
      onMergePapers={noop}
      onRunGrading={noop}
      onRegradePapers={noop}
      onIdentifyPapers={noop}
      onAbortGrading={noop}
      onRefresh={async () => {}}
      onPublish={onPublish}
      onSaveReview={noop}
      onReplaceRubric={noop}
    />,
  )
  return { onDeleteTask, onPublish, onClose }
}

const header = () => screen.getByTestId('grading-detail-header')
const button = (name: string) => within(header()).getByRole('button', { name })
const queryButton = (name: string) => within(header()).queryByRole('button', { name })
const precedes = (a: Element, b: Element) =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0


afterEach(cleanup)

describe('TaskDetail 头部 — 桌面布局不变', () => {
  beforeEach(() => {
    state.compact = false
  })

  it('所有操作都在头部, 没有「更多操作」', () => {
    setup(taskOf())
    for (const name of ['复核', '导出批阅痕迹', '导出成绩汇总', '发布成绩', '删除任务']) {
      expect(button(name), name).toBeTruthy()
    }
    expect(within(header()).getByText('打印顺序')).toBeTruthy()
    expect(queryButton('更多操作')).toBeNull()
  })

  it('操作顺序不变', () => {
    setup(taskOf())
    const order = ['复核', '导出批阅痕迹', '导出成绩汇总', '发布成绩', '删除任务'].map(button)
    for (let i = 1; i < order.length; i += 1) {
      expect(precedes(order[i - 1] as Element, order[i] as Element)).toBe(true)
    }
  })

  it('待复核的考试卷之外: 就绪态的「开始 AI 批改」「退回草稿」「删除任务」也都在头部', () => {
    setup(
      taskOf({
        status: 'ready',
        papers: [paperOf('paper-1', '张三', false)],
      }),
    )
    expect(button('开始 AI 批改')).toBeTruthy()
    expect(button('退回草稿')).toBeTruthy()
    expect(button('删除任务')).toBeTruthy()
    expect(queryButton('更多操作')).toBeNull()
  })

  it('返回键的类名不变 (不加最小宽度)', () => {
    setup(taskOf())
    expect(button('返回列表').className).not.toMatch(/\bmin-w-10\b/)
  })
})

describe('TaskDetail 头部 — 紧凑布局主次分开', () => {
  beforeEach(() => {
    state.compact = true
  })

  it('主操作直接在头部', () => {
    setup(taskOf())
    expect(button('复核')).toBeTruthy()
    expect(button('发布成绩')).toBeTruthy()
  })

  it('次操作默认收起', () => {
    setup(taskOf())
    expect(screen.queryByText('导出批阅痕迹')).toBeNull()
    expect(screen.queryByText('导出成绩汇总')).toBeNull()
    expect(screen.queryByText('打印顺序')).toBeNull()
    expect(screen.queryByRole('button', { name: '删除任务' })).toBeNull()
    expect(screen.queryByTestId('grading-detail-more-actions')).toBeNull()
  })

  it('点「更多操作」展开, 按钮变成「收起操作」; 再点收起', () => {
    setup(taskOf())
    const toggle = button('更多操作')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(button('收起操作').getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId('grading-detail-more-actions')).toBeTruthy()
    expect(button('导出批阅痕迹')).toBeTruthy()
    expect(button('导出成绩汇总')).toBeTruthy()
    expect(within(header()).getByText('打印顺序')).toBeTruthy()
    expect(button('删除任务')).toBeTruthy()
    // 主操作没有被收进去
    expect(button('复核')).toBeTruthy()
    expect(button('发布成绩')).toBeTruthy()
    fireEvent.click(button('收起操作'))
    expect(screen.queryByTestId('grading-detail-more-actions')).toBeNull()
    expect(button('更多操作')).toBeTruthy()
  })

  it('展开后各项都在「更多操作」那一块里, 不散在主操作一行', () => {
    setup(taskOf())
    fireEvent.click(button('更多操作'))
    const more = screen.getByTestId('grading-detail-more-actions')
    for (const name of ['导出批阅痕迹', '导出成绩汇总', '删除任务']) {
      expect(within(more).getByRole('button', { name }), name).toBeTruthy()
    }
    expect(more.contains(button('复核'))).toBe(false)
    expect(more.contains(button('发布成绩'))).toBe(false)
  })

  it('「发布成绩」照旧生效', async () => {
    const { onPublish } = setup(taskOf())
    fireEvent.click(button('发布成绩'))
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith('grading-1'))
  })

  it('就绪态: 「开始 AI 批改」在头部, 「退回草稿」要点开「更多操作」', () => {
    setup(
      taskOf({
        status: 'ready',
        papers: [paperOf('paper-1', '张三', false)],
      }),
    )
    expect(button('开始 AI 批改')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '退回草稿' })).toBeNull()
    fireEvent.click(button('更多操作'))
    expect(button('退回草稿')).toBeTruthy()
  })

  it('删除任务仍是两段式: 点「删除任务」出确认, 点「取消」回到原样', () => {
    const { onDeleteTask } = setup(taskOf())
    fireEvent.click(button('更多操作'))
    fireEvent.click(button('删除任务'))
    expect(button('确认')).toBeTruthy()
    expect(button('取消')).toBeTruthy()
    expect(onDeleteTask).not.toHaveBeenCalled()
    fireEvent.click(button('取消'))
    expect(queryButton('确认')).toBeNull()
    expect(button('删除任务')).toBeTruthy()
    expect(onDeleteTask).not.toHaveBeenCalled()
  })

  // 确认 / 取消就在「更多操作」那一块里。确认框开着时收起它 = 作废这次确认:
  // 不收起的话「收起操作」这个按钮看着像失灵了; 收起了却留着开着的确认框, 下次一开就是「确认」。
  it('确认框开着时点「收起操作」: 面板收起, 这次确认作废', () => {
    const { onDeleteTask } = setup(taskOf())
    fireEvent.click(button('更多操作'))
    fireEvent.click(button('删除任务'))
    expect(button('确认')).toBeTruthy()
    fireEvent.click(button('收起操作'))
    expect(screen.queryByTestId('grading-detail-more-actions')).toBeNull()
    expect(button('更多操作').getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button('更多操作'))
    expect(queryButton('确认')).toBeNull()
    expect(button('删除任务')).toBeTruthy()
    expect(onDeleteTask).not.toHaveBeenCalled()
  })

  it('删除任务: 点「确认」真的删除并关闭', async () => {
    const { onDeleteTask, onClose } = setup(taskOf())
    fireEvent.click(button('更多操作'))
    fireEvent.click(button('删除任务'))
    fireEvent.click(button('确认'))
    expect(onDeleteTask).toHaveBeenCalledWith('grading-1')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('返回键、任务名、状态徽章在同一行容器里, 操作在它下面', () => {
    setup(taskOf())
    const titleRow = button('返回列表').parentElement as HTMLElement
    expect(titleRow.contains(screen.getByRole('heading', { name: '期中卷' }))).toBe(true)
    expect(titleRow.contains(within(header()).getByText('待复核'))).toBe(true)
    expect(titleRow.contains(button('复核'))).toBe(false)
    expect(precedes(titleRow, button('复核'))).toBe(true)
  })

  // ADR 0015: 紧凑布局下按钮不低于 40 像素。返回键不走默认留白, 390 宽的真实窗口里只有 30 宽;
  // 高度由 ea-btn 兜底, 宽度要自己给 (jsdom 量不了尺寸, 钉的是类名)。
  it('返回键不窄于 40 像素', () => {
    setup(taskOf())
    expect(button('返回列表').className).toMatch(/\bmin-w-10\b/)
  })
})

// =============================================================
// 元信息行里带下拉的四块 (班级 / 批改口径 / 批改模式 / 打印顺序)。
// 下拉的宽度跟着最长那个选项走, 英文界面 375 宽的真实窗口里「Grading strategy」那一块宽 367 像素,
// 右边超出面板 8 像素。两种布局都让它们能收缩、放不下时下拉换到标签下一行 ——
// 只在放不下时生效, 桌面上与中文手机上都不变 (紧凑布局里下拉是 16 像素字, 英文选项要有 230 多像素)。
// =============================================================
describe('TaskDetail 元信息行 — 带下拉的几块能收缩、会换行', () => {
  it.each([false, true])('紧凑=%s', (compact) => {
    state.compact = compact
    setup(taskOf())
    // 紧凑布局下「打印顺序」收在「更多操作」里, 先展开
    if (compact) fireEvent.click(button('更多操作'))
    for (const name of ['班级', '批改口径', '批改模式', '打印顺序']) {
      const select = screen.getByRole('combobox', { name })
      const chip = select.parentElement as HTMLElement
      expect(chip.className, name).toMatch(/\bmin-w-0\b/)
      expect(chip.className, name).toMatch(/\bmax-w-full\b/)
      expect(chip.className, name).toMatch(/\bflex-wrap\b/)
      expect(select.className, name).toMatch(/\bmin-w-0\b/)
    }
  })
})
