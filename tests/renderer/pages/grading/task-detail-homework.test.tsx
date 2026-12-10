// =============================================================
// TaskDetail — 日常作业模式在详情页上的行为
// 契约:
//   - 日常作业没有「发布成绩」按钮,导出按钮叫「导出作业汇总」;考试卷照旧(回归锚);
//   - 评分标准是 AI 拟定时给出提示;批完后(复核态)仍可改,保存要先确认,
//     确认后走 onReplaceRubric(清掉已有结果、任务回到就绪),不走普通改量规;
//   - 没有标准时提示「开始批改时 AI 会拟定」;
//   - 拟定失败的收尾进度显示原因,不显示「成功 0 份,失败 0 份」。
// =============================================================

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EAAStudent, GradingTask } from '../../../../src/shared/types'

// 紧凑布局缺省关着 (与没有 matchMedia 的环境一致); 标题那两条用例自己切
const layout = vi.hoisted(() => ({ compact: false }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))
afterEach(() => {
  layout.compact = false
})

const mocks = vi.hoisted(() => ({
  progressCb: null as null | ((event: unknown) => void),
  exportSummaryCsv: vi.fn(async (..._args: unknown[]) => ({
    success: true,
    data: {
      downloadId: 'd1',
      fileName: 'x.csv',
      mimeType: 'text/csv',
      bytes: 3,
      expiresAt: '',
      url: '/downloads/d1',
    },
  })),
}))

vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFiles: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => {
  // 没用到的 grading 方法一律回成功的空信封(详情页只在按钮点下去时才调)
  const grading = {
    onProgress: (cb: (event: unknown) => void) => {
      mocks.progressCb = cb
      return () => {}
    },
    exportSummaryCsv: (...args: unknown[]) => mocks.exportSummaryCsv(...args),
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
    score: 100,
    delta: 0,
    risk: 'low',
    status: 'Active',
    events_count: 0,
    groups: [],
    roles: [],
    class_id: 'G7-1',
  } as unknown as EAAStudent
}

function paperOf(id: string, studentName: string | null): GradingTask['papers'][number] {
  const paper = {
    id,
    studentName,
    files: [{ name: `${id}.jpg`, storedName: `${id}.jpg`, mime: 'image/jpeg', bytes: 10 }],
    uploadedAt: '2026-12-01T00:00:00.000Z',
    status: studentName ? 'graded' : 'unassigned',
  } as GradingTask['papers'][number]
  if (studentName) {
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
    name: '练习册第 12 页',
    semester: '2026-秋',
    status: 'review',
    rubric: RUBRIC,
    papers: [paperOf('paper-1', '张三'), paperOf('paper-2', '李四')],
    createdAt: '',
    updatedAt: '',
    ...overrides,
  } as GradingTask
}

const STUDENTS = [studentOf('张三'), studentOf('李四'), studentOf('王五')]

function setup(task: GradingTask, students: EAAStudent[] = STUDENTS) {
  const onReplaceRubric = vi.fn(async (_taskId: string, _rubric: unknown) => true)
  const onPublish = vi.fn(async () => true)
  const onUpdateTask = vi.fn(async () => true)
  const noop = vi.fn(async () => true)
  render(
    <TaskDetail
      task={task}
      students={students}
      subjectNameById={new Map()}
      busy={false}
      onClose={vi.fn()}
      onUpdateTask={onUpdateTask}
      onDeleteTask={noop}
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
      onReplaceRubric={onReplaceRubric}
    />,
  )
  return { onReplaceRubric, onPublish, onUpdateTask }
}

describe('TaskDetail — 日常作业模式', () => {
  it('考试卷(没有 kind)照旧有「发布成绩」与「导出成绩汇总」(回归锚)', () => {
    setup(taskOf({ kind: undefined, rubricDraftedByAi: undefined }))
    expect(screen.getByText('发布成绩')).toBeTruthy()
    expect(screen.getByText('导出成绩汇总')).toBeTruthy()
    expect(screen.queryByText('作业汇总')).toBeNull()
  })

  it('日常作业: 没有「发布成绩」,导出按钮叫「导出作业汇总」,有作业汇总卡', async () => {
    setup(taskOf({ kind: 'homework', homeworkNotes: '第 2 题单位换算要多讲。' }))
    expect(screen.queryByText('发布成绩')).toBeNull()
    expect(screen.queryByText('重新发布')).toBeNull()
    expect(screen.getByText('导出作业汇总')).toBeTruthy()
    expect(screen.getByText('作业汇总')).toBeTruthy()
    // 名单里没交的与讲评建议(汇总卡的统计必须带上本班名单;「王五」限定在卡片里找,
    // 试卷表每行的学生下拉里也有这个名字)
    const card = screen.getByText('未交 1 人').closest('section')!
    expect(within(card).getByText('王五')).toBeTruthy()
    expect(screen.getByText('第 2 题单位换算要多讲。')).toBeTruthy()

    // 导出: 文件名是「作业汇总」,并带上本班名单(未交名单只能从名单算出来)
    fireEvent.click(screen.getByText('导出作业汇总'))
    await waitFor(() => expect(mocks.exportSummaryCsv).toHaveBeenCalledTimes(1))
    const [taskId, opts] = mocks.exportSummaryCsv.mock.calls[0] as [
      string,
      { fileName: string; rosterNames: string[] },
    ]
    expect(taskId).toBe('grading-1')
    expect(opts.fileName).toContain('作业汇总')
    expect(opts.rosterNames).toEqual(['张三', '李四', '王五'])
  })

  it('评分标准是 AI 拟定时给出核对提示', () => {
    setup(taskOf({ kind: 'homework', rubricDraftedByAi: true }))
    expect(screen.getByText(/这份标准是 AI 从学生作业拟定的/)).toBeTruthy()
  })

  it('班级名单是空的(没导学生): 汇总卡如实写「没有班级名单，未交未统计」,不写「全班都交了」', () => {
    setup(taskOf({ kind: 'homework' }), [])
    expect(screen.getByText('没有班级名单，未交未统计')).toBeTruthy()
    expect(screen.queryByText('全班都交了')).toBeNull()
  })

  it('还没开批的日常作业: 汇总卡写「还没有批改结果」,不写「全都做对了」', () => {
    const papers = [paperOf('paper-1', '张三'), paperOf('paper-2', '李四')]
    for (const paper of papers) {
      delete paper.ai
      paper.status = 'pending'
    }
    setup(taskOf({ kind: 'homework', status: 'ready', papers }))
    expect(screen.getByText('还没有批改结果')).toBeTruthy()
    expect(screen.queryByText('全都做对了')).toBeNull()
  })

  it('还没有标准的日常作业: 提示开始批改时 AI 会拟定', () => {
    setup(taskOf({ kind: 'homework', status: 'draft', rubric: [], papers: [] }))
    expect(
      screen.getByText(/开始批改时 AI 会从学生作业拟定题目与判定要点/),
    ).toBeTruthy()
    // 空着的时候才说「可不填」
    expect(screen.getByText('评分标准（可不填）')).toBeTruthy()
  })

  it('量规已经有了(或已批完)时标题只写「评分标准」; 空着才写「可不填」', () => {
    setup(taskOf({ kind: 'homework' }))
    expect(screen.getByRole('heading', { name: '评分标准' })).toBeTruthy()
    expect(screen.queryByText('评分标准（可不填）')).toBeNull()
  })

  it('详情页显示教师写的作业要求', () => {
    setup(taskOf({ kind: 'homework', homeworkBrief: '课本第 42 页 1–8 题；计算题要写过程' }))
    expect(screen.getByText('作业要求：课本第 42 页 1–8 题；计算题要写过程')).toBeTruthy()
  })

  it('没写作业要求时不留空的「作业要求：」', () => {
    setup(taskOf({ kind: 'homework' }))
    expect(screen.queryByText(/^作业要求：/)).toBeNull()
  })

  it('作业要求可以直接改: 保存走 onUpdateTask, 与对话里改是同一个入口(ADR 0023)', async () => {
    const { onUpdateTask } = setup(
      taskOf({ kind: 'homework', homeworkBrief: '课本第 42 页 1–8 题', status: 'ready' }),
    )
    fireEvent.click(screen.getByRole('button', { name: '修改作业要求' }))
    // 详情页上还有量规编辑器的输入框: 按预填的内容找到作业要求那一个
    fireEvent.change(screen.getByDisplayValue('课本第 42 页 1–8 题'), { target: { value: '课本第 43 页' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(onUpdateTask).toHaveBeenCalledWith('grading-1', { homeworkBrief: '课本第 43 页' })
  })

  it('批改进行中: 作业要求看得见、改不了', () => {
    setup(taskOf({ kind: 'homework', homeworkBrief: '课本第 42 页', status: 'grading' }))
    expect(screen.getByText('作业要求：课本第 42 页')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '修改作业要求' })).toBeNull()
  })

  it('考试卷不出「作业要求」这一块', () => {
    setup(taskOf({ kind: undefined }))
    expect(screen.queryByRole('button', { name: '添加作业要求' })).toBeNull()
  })

  it('紧凑布局下标题按内容宽度占位,不被徽标和按钮挤成一个字', () => {
    // 平板竖屏也是紧凑布局 (ADR 0025): 这条窄屏写法跟着 useCompactLayout 走, 不借 Tailwind 的 md 断点
    layout.compact = true
    setup(taskOf({ kind: 'homework' }))
    const title = screen.getByRole('heading', { name: '练习册第 12 页' })
    expect(title.className.split(/\s+/)).toContain('flex-auto')
    // 超长标题在这一行内截断(留出返回键的位置),不把后面的徽标顶出去
    expect(title.className.split(/\s+/)).toContain('max-w-[calc(100%-3rem)]')
    expect(title.className).not.toContain('min-w-[10rem]')
  })

  it('桌面布局下标题至少占十个字宽: 操作按钮多时让按钮换行, 不把标题挤成「1…」', () => {
    setup(taskOf({ kind: 'homework' }))
    const title = screen.getByRole('heading', { name: '练习册第 12 页' })
    expect(title.className.split(/\s+/)).toContain('min-w-[10rem]')
    expect(title.className.split(/\s+/)).not.toContain('flex-auto')
    expect(title.className).not.toContain('max-w-[calc(100%-3rem)]')
  })

  it('复核态改标准: 先出现确认,确认后才走换标准重批', () => {
    const { onReplaceRubric, onUpdateTask } = setup(taskOf({ kind: 'homework' }))
    // 复核态下评分标准仍可编辑
    fireEvent.change(screen.getByDisplayValue('第 1 题'), { target: { value: '第 1 题(计算)' } })
    fireEvent.click(screen.getByText('保存量规'))
    // 两段式: 第一次点保存只出确认
    expect(onReplaceRubric).not.toHaveBeenCalled()
    expect(onUpdateTask).not.toHaveBeenCalled()
    expect(screen.getByText(/改了标准要按新标准全部重批/)).toBeTruthy()
    fireEvent.click(screen.getByText('保存，之后重新批改'))
    expect(onReplaceRubric).toHaveBeenCalledTimes(1)
    const [taskId, rubric] = onReplaceRubric.mock.calls[0] as [string, Array<{ title: string }>]
    expect(taskId).toBe('grading-1')
    expect(rubric.map((q) => q.title)).toEqual(['第 1 题(计算)', '第 2 题'])
    // 普通改量规的入口不走(它会被服务层以「量规锁定」拒绝)
    expect(onUpdateTask).not.toHaveBeenCalled()
  })

  it('复核态改标准: 点取消不提交', () => {
    const { onReplaceRubric } = setup(taskOf({ kind: 'homework' }))
    fireEvent.change(screen.getByDisplayValue('第 1 题'), { target: { value: '第 1 题(计算)' } })
    fireEvent.click(screen.getByText('保存量规'))
    fireEvent.click(screen.getByText('取消'))
    expect(onReplaceRubric).not.toHaveBeenCalled()
  })

  it('拟定失败的那一瞬间(还没收尾)也显示原因,不显示「批改失败：（0/0）」', () => {
    setup(taskOf({ kind: 'homework', status: 'grading', rubric: [] }))
    act(() => {
      mocks.progressCb?.({
        taskId: 'grading-1',
        phase: 'failed',
        prepare: true,
        error: '拟定输出不是有效 JSON',
      })
    })
    expect(screen.getByText(/没能拟定作业标准/)).toBeTruthy()
    expect(screen.queryByText(/批改失败：/)).toBeNull()
    expect(screen.queryByText(/成功 0 份/)).toBeNull()
  })

  it('拟定失败的收尾进度显示原因,不显示「成功 0 份」', () => {
    setup(taskOf({ kind: 'homework', status: 'ready', rubric: [] }))
    act(() => {
      mocks.progressCb?.({
        taskId: 'grading-1',
        phase: 'done',
        total: 0,
        gradedCount: 0,
        failedCount: 0,
        prepare: true,
        error: '拟定输出不是有效 JSON',
      })
    })
    expect(screen.getByText(/没能拟定作业标准/)).toBeTruthy()
    expect(screen.getByText(/拟定输出不是有效 JSON/)).toBeTruthy()
    expect(screen.queryByText(/成功 0 份/)).toBeNull()
  })
})
