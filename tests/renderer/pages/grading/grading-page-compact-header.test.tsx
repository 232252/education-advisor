// =============================================================
// GradingPage 的页头在紧凑布局下让位 (ADR 0024 第 1 条)
// 选了任务之后任务详情占满内容区, 详情头部自带返回与标题 —— 页头 (标题、副标题、
// 刷新 / 完全交给 AI / 新建任务, 手机上约 170 像素) 不再叠在它上面; 回到列表才有。
// 反馈条 (错误 / 提示) 两种布局下都贴在最上面。桌面布局页头照旧。
// =============================================================

import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  compact: false,
  grading: {} as Record<string, unknown>,
}))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => state.compact,
}))
vi.mock('../../../../src/renderer/pages/Grading/hooks/useGradingData', () => ({
  useGradingData: () => state.grading,
}))
vi.mock('../../../../src/renderer/pages/Grading/components/TaskDetail', () => ({
  TaskDetail: () => <div data-testid="grading-detail-stub" />,
}))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    eaa: { listStudents: async () => ({ success: true, data: { students: [] } }) },
    class: { list: async () => ({ success: true, data: [] }) },
    academic: { getConfig: async () => ({ success: false }) },
  }),
  errText: (e: unknown) => String(e),
}))

import { GradingPage } from '../../../../src/renderer/pages/Grading/GradingPage'
import { resetClassStoreForTest } from '../../../../src/renderer/stores/class/store'
import { resetStudentStoreForTest } from '../../../../src/renderer/stores/student/store'

const noop = () => {}
const task = {
  id: 't1',
  name: '期中卷',
  status: 'review',
  semester: '2026 秋',
  className: '',
  papers: [],
  rubric: [],
}

/** 没用到的回调一律给空函数: 这里只看版面 */
function gradingWith(extra: Record<string, unknown>) {
  const names = [
    'updateTask', 'deleteTask', 'setStatus', 'importPapers', 'assignPaper', 'removePaper', 'mergePapers',
    'runGrading', 'regradePapers', 'identifyPapers', 'abortGrading', 'refresh', 'publish', 'saveReview',
    'loadTasks', 'clearFeedback', 'autopilot', 'createTask', 'selectTask',
  ]
  return {
    ...Object.fromEntries(names.map((name) => [name, noop])),
    detail: null,
    tasks: [task],
    loading: false,
    listReady: true,
    busy: false,
    errorMsg: null,
    notice: null,
    ...extra,
  }
}

const renderPage = () =>
  render(
    <MemoryRouter>
      <GradingPage />
    </MemoryRouter>,
  )

const pageTitle = () => screen.queryByRole('heading', { level: 1, name: 'AI 批改作业' })
const above = (first: Element, second: Element) =>
  (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0

afterEach(cleanup)

describe('GradingPage 紧凑布局 — 选了任务就不出页头', () => {
  beforeEach(() => {
    state.compact = true
    resetStudentStoreForTest()
    resetClassStoreForTest()
  })

  it('没选任务: 页头在 (标题与三个操作)', () => {
    state.grading = gradingWith({})
    renderPage()
    expect(pageTitle()).toBeTruthy()
    expect(screen.getByRole('button', { name: '刷新' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '完全交给 AI' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '新建任务' })).toBeTruthy()
    expect(screen.getByTestId('grading-task-list')).toBeTruthy()
  })

  it('选了任务: 页头不在, 详情占满', () => {
    state.grading = gradingWith({ detail: task })
    renderPage()
    expect(screen.getByTestId('grading-detail-pane')).toBeTruthy()
    expect(screen.getByTestId('grading-detail-stub')).toBeTruthy()
    expect(pageTitle()).toBeNull()
    expect(screen.queryByRole('button', { name: '刷新' })).toBeNull()
    expect(screen.queryByRole('button', { name: '完全交给 AI' })).toBeNull()
    expect(screen.queryByRole('button', { name: '新建任务' })).toBeNull()
    // 分栏的左栏 (任务列表) 留空藏着: 不出列表, 也不走上下堆叠 (堆叠会在详情顶上多出一条灰色分隔)
    expect(screen.queryByTestId('grading-task-list')).toBeNull()
    expect(screen.queryByRole('button', { name: /期中卷/ })).toBeNull()
    expect(screen.queryByTestId('split-pane-stacked')).toBeNull()
  })

  it('反馈条照旧贴在最上面、在详情之前', () => {
    state.grading = gradingWith({ detail: task, errorMsg: '出错了', notice: '已保存' })
    renderPage()
    const error = screen.getByText('出错了')
    const notice = screen.getByText('已保存')
    expect(error).toBeTruthy()
    expect(notice).toBeTruthy()
    const pane = screen.getByTestId('grading-detail-pane')
    expect(above(error, pane)).toBe(true)
    expect(above(notice, pane)).toBe(true)
    expect(above(error, notice)).toBe(true)
    // 反馈条自带关闭
    expect(error.parentElement?.contains(screen.getByRole('button', { name: '关闭' }))).toBe(true)
  })

  it('平板转屏 (紧凑 → 桌面 → 紧凑): 任务详情不重挂载', () => {
    // 改卷改到一半转个屏, 正在复核的那一份和没保存的改分都在任务详情里 (ADR 0025)
    state.grading = gradingWith({ detail: task })
    const rendered = renderPage()
    const detailBefore = screen.getByTestId('grading-detail-stub')

    state.compact = false
    rendered.rerender(
      <MemoryRouter>
        <GradingPage />
      </MemoryRouter>,
    )
    expect(screen.getByRole('button', { name: /期中卷/ })).toBeTruthy()
    expect(screen.getByTestId('grading-detail-stub')).toBe(detailBefore)
    expect(screen.queryByTestId('grading-detail-pane')).toBeNull()

    state.compact = true
    rendered.rerender(
      <MemoryRouter>
        <GradingPage />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('grading-detail-pane')).toBeTruthy()
    expect(screen.queryByTestId('grading-task-list')).toBeNull()
    expect(screen.getByTestId('grading-detail-stub')).toBe(detailBefore)
  })
})

describe('GradingPage 桌面布局 — 选了任务页头照旧', () => {
  beforeEach(() => {
    state.compact = false
    resetStudentStoreForTest()
    resetClassStoreForTest()
  })

  it('页头在, 列表与详情分栏并存', () => {
    state.grading = gradingWith({ detail: task })
    renderPage()
    expect(pageTitle()).toBeTruthy()
    expect(screen.getByRole('button', { name: '完全交给 AI' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '新建任务' })).toBeTruthy()
    expect(screen.getByTestId('grading-detail-stub')).toBeTruthy()
    expect(screen.getByRole('button', { name: /期中卷/ })).toBeTruthy()
  })
})
