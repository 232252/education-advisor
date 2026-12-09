// =============================================================
// startGrading — 自动发布前先看有没有需要教师处理的卷 + 批完汇报
//
// 契约(ADR 0021 第 6、7、8、10 条):
//   - 自动发布前读收尾后的任务: 认不出 / 批改失败 / 把握低的题 / 双评分歧, 任何一样存在就不发布,
//     任务停在「待复核」;「中」把握不拦; 都没有才照旧发布;
//   - 手工流程(没带 autoPublish)不发布, 但同样发汇报(汇报里不说「先不发布」);
//   - 汇报(grading:completed)在收尾、定状态、决定发不发布之后才发, 在进度 done 之后;
//   - 考试卷批完多一次纯文本调用写结果摘要(落 completionSummary); 写不出来不影响结果、发布与汇报;
//     日常作业的那段话就是讲评建议, 不多一次调用;
//   - 窗口不在前台才弹桌面通知; 汇报发不出去也不留下未处理的拒绝。
// 服务层用内存任务替身(状态随调用变化), 模型调用按 systemPrompt 分派。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = await vi.hoisted(async () => {
  const { fileTmpDir } = await import('./helpers/temp-dir')
  let userData = ''
  return {
    getPath: (name: string) => {
      if (name === 'userData') return (userData ||= `${fileTmpDir()}/grading-completion-run-test`)
      throw new Error(`Unexpected path: ${name}`)
    },
    settings: { grading: {} as Record<string, string> },
    resolveModel: vi.fn(),
    getApiKey: vi.fn(),
    completeGradingCall: vi.fn(),
    sendToRenderer: vi.fn(),
    isFocused: vi.fn(),
    toast: vi.fn(),
    gs: {
      getTask: vi.fn(),
      setStatus: vi.fn(),
      saveAiResult: vi.fn(),
      savePaperError: vi.fn(),
      saveAiDraftedRubric: vi.fn(),
      saveHomeworkNotes: vi.fn(),
      saveCompletionSummary: vi.fn(),
      publishTask: vi.fn(),
      resetPaperForRegrade: vi.fn(),
      applyPaperSnapshot: vi.fn(),
      paperFilePath: vi.fn(),
    },
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  completeSimple: vi.fn(),
  getEnvApiKey: () => undefined,
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => mocks.settings },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: (providerId: string) => mocks.getApiKey(providerId) },
}))
vi.mock('../../src/main/services/pi-ai/model-utils', () => ({
  resolveModel: (...args: unknown[]) => mocks.resolveModel(...args),
}))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: (...args: unknown[]) => mocks.completeGradingCall(...args),
  resetGradingDshRuntime: () => {},
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({ gradingService: mocks.gs }))
vi.mock('../../src/main/ipc/academic/cache', () => ({
  invalidateOnExamsWrite: vi.fn(),
  invalidateOnGradesWrite: vi.fn(),
}))
vi.mock('../../src/main/ipc/broadcast', () => ({
  sendToRenderer: (...args: unknown[]) => mocks.sendToRenderer(...args),
}))
vi.mock('../../src/main/services/desktop-notify', () => ({
  isAnyWindowFocused: (...args: unknown[]) => mocks.isFocused(...args),
  showDesktopNotification: (...args: unknown[]) => mocks.toast(...args),
}))
// 读图不碰盘: 抽了几页就回几张图
vi.mock('../../src/main/services/grading/image-budget', () => ({
  loadPaperImageParts: vi.fn(async (_taskId: string, files: unknown[]) =>
    files.map(() => ({ type: 'image', data: 'AAA=', mimeType: 'image/jpeg' })),
  ),
}))

import {
  abortGrading,
  regradePapers,
  startGrading,
} from '../../src/main/services/grading/grading-pipeline'
import { IPC_GRADING_COMPLETED } from '../../src/shared/ipc-channels'
import type { GradingCompletedEvent, GradingPaper, GradingTask } from '../../src/shared/types'

type Task = GradingTask
const state: { task: Task } = { task: null as unknown as Task }

const RUBRIC = [
  { id: 'q-1', title: '第 1 题', fullMark: 10, order: 1, referenceAnswer: '答案 42' },
  { id: 'q-2', title: '第 2 题', fullMark: 10, order: 2 },
]

function paperOf(id: string, studentName: string | null, graded = false): GradingPaper {
  return {
    id,
    studentName,
    files: [{ name: `${id}.jpg`, storedName: `${id}.jpg`, mime: 'image/jpeg', bytes: 10 }],
    uploadedAt: '',
    status: graded ? 'graded' : 'pending',
    ...(graded
      ? {
          ai: {
            questions: [
              { questionId: 'q-1', score: 6 },
              { questionId: 'q-2', score: 10 },
            ],
            totalScore: 16,
            model: { provider: 'p', model: 'm' },
            finishedAt: '',
          },
        }
      : {}),
  } as GradingPaper
}

/** 一份认不出的卷: 有扫描件、没有归属, 卷面读到了姓名与候选名 */
function unrecognizedPaper(id: string): GradingPaper {
  return {
    ...paperOf(id, null),
    status: 'unassigned',
    identity: { name: '张五', number: '12', candidates: ['张三', '张四'], readAt: '' },
  }
}

/** 摆一个考试卷任务(缺省: 就绪、快改、两份待批的卷) */
function resetTask(overrides: Partial<Task> = {}): void {
  state.task = {
    id: 'task-1',
    name: '九班专题',
    semester: 's',
    kind: 'exam',
    status: 'ready',
    gradingStrategy: 'fast',
    rubric: RUBRIC,
    papers: [paperOf('paper-1', '张三'), paperOf('paper-2', '李四')],
    createdAt: '',
    updatedAt: '',
    ...overrides,
  } as Task
}

const PRIMARY = { id: 'model-a', provider: 'prov-a', name: '视觉模型', input: ['text', 'image'], maxTokens: 8192 }

function configureModel(): void {
  mocks.settings = { grading: { provider: 'prov-a', model: 'model-a' } }
  mocks.resolveModel.mockImplementation(() => PRIMARY)
  mocks.getApiKey.mockImplementation(() => 'test-key')
}

/** 内存版服务层: 各写入真实改动 state.task, 后续 getTask 读到的是改过的 */
function wireService(): void {
  const clone = () => structuredClone(state.task)
  mocks.gs.getTask.mockImplementation(async () => clone())
  mocks.gs.setStatus.mockImplementation(async (_id: string, status: Task['status']) => {
    state.task.status = status
    return clone()
  })
  mocks.gs.saveAiDraftedRubric.mockImplementation(async (_id: string, rubric: Task['rubric']) => {
    state.task.rubric = rubric
    state.task.rubricDraftedByAi = true
    return clone()
  })
  mocks.gs.saveAiResult.mockImplementation(async (_id: string, paperId: string, result: unknown) => {
    const paper = state.task.papers.find((p) => p.id === paperId)
    if (!paper) throw new Error(`试卷不存在: ${paperId}`)
    paper.ai = result as GradingPaper['ai']
    paper.status = 'graded'
    return clone()
  })
  mocks.gs.savePaperError.mockImplementation(async (_id: string, paperId: string, error: string) => {
    const paper = state.task.papers.find((p) => p.id === paperId)
    if (!paper) throw new Error(`试卷不存在: ${paperId}`)
    paper.error = error
    paper.status = 'failed'
    return clone()
  })
  mocks.gs.saveHomeworkNotes.mockImplementation(async (_id: string, notes: string) => {
    state.task.homeworkNotes = notes
    return clone()
  })
  mocks.gs.saveCompletionSummary.mockImplementation(async (_id: string, summary: string) => {
    state.task.completionSummary = summary
    return clone()
  })
  mocks.gs.publishTask.mockImplementation(async () => {
    state.task.status = 'published'
    return { task: clone(), published: 2, skipped: [] }
  })
  mocks.gs.resetPaperForRegrade.mockImplementation(async (_id: string, paperId: string) => {
    const paper = state.task.papers.find((p) => p.id === paperId)
    if (!paper) throw new Error(`试卷不存在: ${paperId}`)
    paper.ai = undefined
    paper.review = undefined
    paper.status = 'pending'
    return clone()
  })
}

// ===== 模型替身: 按 systemPrompt 分派 =====

const SUMMARY_MARK = '请写一段给老师看的批完汇报'
const NOTES_MARK = '请写一段给老师看的讲评建议'
const isSummary = (systemPrompt: string) => systemPrompt.includes(SUMMARY_MARK)
const isNotes = (systemPrompt: string) => systemPrompt.includes(NOTES_MARK)

const gradeReply = (confidence?: 'low' | 'medium') =>
  JSON.stringify({
    questions: [
      { questionId: 'q-1', score: 8, ...(confidence ? { confidence } : {}) },
      { questionId: 'q-2', score: 10 },
    ],
  })
const GRADE_REPLY = gradeReply()

const assistant = (text: string) => ({
  role: 'assistant',
  timestamp: 0,
  content: text ? [{ type: 'text', text }] : [],
  api: 'x',
  provider: 'prov-a',
  model: 'model-a',
  stopReason: 'stop',
})

type Reply = (systemPrompt: string) => string

/** 缺省脚本: 逐份批改 → 逐题分, 结果摘要 / 讲评建议 → 一段话 */
const happyPath: Reply = (systemPrompt) => {
  if (isSummary(systemPrompt)) return '整体不错,第 1 题要多讲。'
  if (isNotes(systemPrompt)) return '第 1 题要多讲。'
  return GRADE_REPLY
}

function replyWith(handler: Reply): void {
  mocks.completeGradingCall.mockImplementation(async (_model, ctx: { systemPrompt: string }) =>
    assistant(handler(ctx.systemPrompt)),
  )
}

type Call = {
  phase?: string
  error?: string
  prepare?: boolean
  aborted?: boolean
  gradedCount?: number
}
const progressOf = (phase: string): Call[] =>
  mocks.sendToRenderer.mock.calls
    .map((call) => call[2] as Call | undefined)
    .filter((p): p is Call => p?.phase === phase)
const completedIndex = () =>
  mocks.sendToRenderer.mock.calls.findIndex((call) => call[1] === IPC_GRADING_COMPLETED)
const completed = () =>
  mocks.sendToRenderer.mock.calls[completedIndex()]?.[2] as GradingCompletedEvent | undefined
const modelCalls = () =>
  mocks.completeGradingCall.mock.calls.map((call) => (call[1] as { systemPrompt: string }).systemPrompt)
const classify = (s: string) => (isSummary(s) ? 'summary' : isNotes(s) ? 'notes' : 'grade')
const none = { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 }

/** 等批改作业收尾(最后一个进度事件是 done) */
async function untilDone(): Promise<void> {
  await vi.waitFor(() => expect(progressOf('done')).toHaveLength(1))
}

/** 等批完汇报发出 */
async function untilCompleted(): Promise<GradingCompletedEvent> {
  await vi.waitFor(() => expect(completed()).toBeDefined())
  return completed() as GradingCompletedEvent
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isFocused.mockReturnValue(false)
  resetTask()
  configureModel()
  wireService()
  replyWith(happyPath)
})

describe('startGrading — 自动发布前先看有没有需要教师处理的卷', () => {
  it('全都批好: 照旧自动发布, 汇报里说已发布', async () => {
    await startGrading('task-1', null, [], { autoPublish: true })
    const event = await untilCompleted()
    expect(mocks.gs.publishTask).toHaveBeenCalledTimes(1)
    expect(event).toMatchObject({
      taskId: 'task-1',
      taskName: '九班专题',
      kind: 'exam',
      status: 'published',
      gradedCount: 2,
      failedCount: 0,
      aborted: false,
      published: true,
      heldBack: false,
      attention: none,
      summary: '整体不错,第 1 题要多讲。',
    })
  })

  it('有认不出的卷: 不发布, 任务停在待复核, 汇报列出卷面读到的姓名与候选名', async () => {
    resetTask({ papers: [paperOf('paper-1', '张三'), paperOf('paper-2', '李四'), unrecognizedPaper('paper-3')] })
    await startGrading('task-1', null, [], { autoPublish: true })
    const event = await untilCompleted()
    expect(mocks.gs.publishTask).not.toHaveBeenCalled()
    expect(state.task.status).toBe('review')
    expect(event.published).toBe(false)
    expect(event.heldBack).toBe(true)
    expect(event.status).toBe('review')
    expect(event.attention).toEqual({
      unrecognized: [{ paperId: 'paper-3', name: '张五', number: '12', candidates: ['张三', '张四'] }],
      failed: 0,
      lowConfidence: 0,
      disputed: 0,
      total: 1,
    })
  })

  it('批改失败的卷: 不发布, 汇报里带失败份数', async () => {
    let gradeCalls = 0
    mocks.completeGradingCall.mockImplementation(async (_model, ctx: { systemPrompt: string }) => {
      if (isSummary(ctx.systemPrompt)) return assistant('整体不错。')
      // 第二份卷批改失败
      gradeCalls++
      if (gradeCalls === 2) throw new Error('模型超时')
      return assistant(GRADE_REPLY)
    })
    await startGrading('task-1', null, [], { autoPublish: true })
    const event = await untilCompleted()
    expect(mocks.gs.publishTask).not.toHaveBeenCalled()
    expect(event).toMatchObject({ gradedCount: 1, failedCount: 1, published: false, heldBack: true })
    expect(event.attention).toMatchObject({ failed: 1, total: 1 })
  })

  it('带「把握低」的题: 不发布;「中」把握不拦, 照旧发布', async () => {
    replyWith((s) => (isSummary(s) ? '整体不错。' : gradeReply('low')))
    await startGrading('task-1', null, [], { autoPublish: true })
    const low = await untilCompleted()
    expect(mocks.gs.publishTask).not.toHaveBeenCalled()
    expect(low.attention).toMatchObject({ lowConfidence: 2, total: 2 })
    expect(low.heldBack).toBe(true)

    vi.clearAllMocks()
    mocks.isFocused.mockReturnValue(false)
    resetTask()
    wireService()
    replyWith((s) => (isSummary(s) ? '整体不错。' : gradeReply('medium')))
    await startGrading('task-1', null, [], { autoPublish: true })
    const medium = await untilCompleted()
    expect(mocks.gs.publishTask).toHaveBeenCalledTimes(1)
    expect(medium.attention.total).toBe(0)
    expect(medium.published).toBe(true)
  })

  it('之前留下的双评分歧(这一轮没重批的卷)同样拦住发布', async () => {
    resetTask({
      papers: [
        paperOf('paper-1', '张三'),
        { ...paperOf('paper-2', '李四', true), disputedQuestions: ['q-1'] },
      ],
    })
    await startGrading('task-1', null, [], { autoPublish: true })
    const event = await untilCompleted()
    expect(mocks.gs.saveAiResult).toHaveBeenCalledTimes(1)
    expect(mocks.gs.publishTask).not.toHaveBeenCalled()
    expect(event.heldBack).toBe(true)
    expect(event.attention).toMatchObject({ disputed: 1, total: 1 })
  })

  it('手工流程(没带 autoPublish): 不发布, 但照样发汇报, 汇报里不说「先不发布」', async () => {
    await startGrading('task-1', null)
    const event = await untilCompleted()
    expect(mocks.gs.publishTask).not.toHaveBeenCalled()
    expect(event).toMatchObject({ published: false, heldBack: false, status: 'review', gradedCount: 2 })
    expect(state.task.completionSummary).toBe('整体不错,第 1 题要多讲。')
  })

  it('汇报在进度 done 之后、任务状态与发布都定下之后才发', async () => {
    await startGrading('task-1', null, [], { autoPublish: true })
    await untilCompleted()
    const calls = mocks.sendToRenderer.mock.calls
    const doneIndex = calls.findIndex((call) => (call[2] as Call | undefined)?.phase === 'done')
    expect(doneIndex).toBeGreaterThanOrEqual(0)
    expect(completedIndex()).toBeGreaterThan(doneIndex)
    const completedOrder = mocks.sendToRenderer.mock.invocationCallOrder[completedIndex()] ?? 0
    expect(mocks.gs.publishTask.mock.invocationCallOrder[0]).toBeLessThan(completedOrder)
    const setStatusOrders = mocks.gs.setStatus.mock.invocationCallOrder
    expect(setStatusOrders[setStatusOrders.length - 1]).toBeLessThan(completedOrder)
  })
})

describe('startGrading — 批完汇报里的一段话', () => {
  it('考试卷: 逐份批改之后多一次纯文本调用写结果摘要, 不送图', async () => {
    await startGrading('task-1', null)
    await untilCompleted()
    expect(modelCalls().map(classify)).toEqual(['grade', 'grade', 'summary'])
    expect(mocks.gs.saveCompletionSummary).toHaveBeenCalledWith('task-1', '整体不错,第 1 题要多讲。')
    const summaryCall = mocks.completeGradingCall.mock.calls.find((c) => isSummary(c[1].systemPrompt))
    const parts = (summaryCall?.[1] as { messages: Array<{ content: unknown }> }).messages[0]?.content
    expect(Array.isArray(parts) && parts.every((p) => p.type === 'text')).toBe(true)
  })

  it('摘要写不出来或调用失败: 不影响批改结果、发布与汇报', async () => {
    mocks.completeGradingCall.mockImplementation(async (_model, ctx: { systemPrompt: string }) => {
      if (isSummary(ctx.systemPrompt)) throw new Error('网络断了')
      return assistant(GRADE_REPLY)
    })
    await startGrading('task-1', null, [], { autoPublish: true })
    const event = await untilCompleted()
    expect(mocks.gs.saveCompletionSummary).not.toHaveBeenCalled()
    expect(mocks.gs.saveAiResult).toHaveBeenCalledTimes(2)
    expect(mocks.gs.publishTask).toHaveBeenCalledTimes(1)
    expect('summary' in event).toBe(false)

    vi.clearAllMocks()
    mocks.isFocused.mockReturnValue(false)
    resetTask()
    wireService()
    replyWith((s) => (isSummary(s) ? '   ' : GRADE_REPLY))
    await startGrading('task-1', null)
    const blank = await untilCompleted()
    expect(mocks.gs.saveCompletionSummary).not.toHaveBeenCalled()
    expect('summary' in blank).toBe(false)
  })

  it('日常作业: 汇报里的一段话就是讲评建议, 不再多一次调用', async () => {
    resetTask({ kind: 'homework' })
    await startGrading('task-1', null)
    const event = await untilCompleted()
    expect(modelCalls().map(classify)).toEqual(['grade', 'grade', 'notes'])
    expect(mocks.gs.saveCompletionSummary).not.toHaveBeenCalled()
    expect(event.kind).toBe('homework')
    expect(event.summary).toBe('第 1 题要多讲。')
  })

  it('AI 拟定作业标准失败: 汇报带原因, 任务状态是就绪, 没有份数', async () => {
    resetTask({ kind: 'homework', rubric: [] })
    replyWith(() => '看不清')
    await startGrading('task-1', null, [], { autoPublish: true })
    const event = await untilCompleted()
    expect(event).toMatchObject({
      kind: 'homework',
      status: 'ready',
      gradedCount: 0,
      failedCount: 0,
      aborted: false,
      published: false,
      heldBack: false,
    })
    expect(event.error).toContain('不是有效 JSON')
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining('没能开始批改') }),
    )
  })

  it('中止: 汇报说已中止、带已批份数, 不发布', async () => {
    let abortedOnce = false
    mocks.completeGradingCall.mockImplementation(async (_model, ctx: { systemPrompt: string }) => {
      if (!isSummary(ctx.systemPrompt) && !abortedOnce) {
        abortedOnce = true
        abortGrading('task-1')
      }
      return assistant(happyPath(ctx.systemPrompt))
    })
    await startGrading('task-1', null, [], { autoPublish: true })
    const event = await untilCompleted()
    expect(event.aborted).toBe(true)
    expect(event.gradedCount).toBeLessThan(2)
    expect(event.published).toBe(false)
    expect(mocks.gs.publishTask).not.toHaveBeenCalled()
    expect(event.status).toBe(state.task.status)
  })
})

describe('startGrading — 桌面通知与兜错', () => {
  it('窗口不在前台: 弹一条桌面通知, 标题按数据拼', async () => {
    await startGrading('task-1', null, [], { autoPublish: true })
    await untilCompleted()
    expect(mocks.toast).toHaveBeenCalledTimes(1)
    expect(mocks.toast).toHaveBeenCalledWith({
      title: '「九班专题」批完了:2 份全部批好,成绩已发布',
      body: '整体不错,第 1 题要多讲。',
      onClick: expect.any(Function),
    })
  })

  it('窗口在前台: 不弹桌面通知, 汇报照发', async () => {
    mocks.isFocused.mockReturnValue(true)
    await startGrading('task-1', null, [], { autoPublish: true })
    await untilCompleted()
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(completed()).toBeDefined()
  })

  it('汇报发不出去: 不留下未处理的 Promise 拒绝, 桌面通知照弹', async () => {
    mocks.sendToRenderer.mockImplementation((_win, channel: unknown) => {
      if (channel === IPC_GRADING_COMPLETED) throw new Error('页面连接断了')
    })
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      await startGrading('task-1', null, [], { autoPublish: true })
      await untilDone()
      await new Promise((resolve) => setTimeout(resolve, 20))
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
    expect(unhandled).toEqual([])
    expect(mocks.gs.publishTask).toHaveBeenCalledTimes(1)
    expect(mocks.toast).toHaveBeenCalledTimes(1)
  })
})

describe('regradePapers — 结果摘要跟着变', () => {
  beforeEach(() => {
    resetTask({
      status: 'review',
      papers: [paperOf('paper-1', '张三', true), paperOf('paper-2', '李四', true)],
    })
  })

  it('考试卷重改结束后重写结果摘要; 不发批完汇报', async () => {
    await regradePapers('task-1', ['paper-1'], null)
    await untilDone()
    expect(modelCalls().map(classify)).toEqual(['grade', 'summary'])
    expect(mocks.gs.saveCompletionSummary).toHaveBeenCalledWith('task-1', '整体不错,第 1 题要多讲。')
    expect(completed()).toBeUndefined()
  })
})
