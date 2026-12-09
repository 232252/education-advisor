// =============================================================
// startGrading / regradePapers — 日常作业模式在批改流程里的行为
//
// 契约:
//   - 日常作业没有量规也放行开批; 批改作业里先「AI 拟定作业标准」(进度有这一步),
//     落成量规后再按原有档位逐份批改; 已有量规的日常作业不拟定;
//   - 考试卷没有量规仍然拒绝开批(回归);
//   - 拟定失败: 不批改,任务回到「就绪」,进度事件带原因(prepare 标记),不是某份卷失败;
//   - 日常作业批完不自动发布(即使调用方带了 autoPublish);
//   - 批完写一段讲评建议; 写不出来不影响批改结果; 重改结束后重写。
// 服务层用内存任务替身(状态随调用变化),模型调用按 systemPrompt 分派。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = await vi.hoisted(async () => {
  const { fileTmpDir } = await import('./helpers/temp-dir')
  let userData = ''
  return {
    getPath: (name: string) => {
      if (name === 'userData') return (userData ||= `${fileTmpDir()}/grading-hw-run-test`)
      throw new Error(`Unexpected path: ${name}`)
    },
    settings: { grading: {} as Record<string, string> },
    resolveModel: vi.fn(),
    getApiKey: vi.fn(),
    completeGradingCall: vi.fn(),
    sendToRenderer: vi.fn(),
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
// 读图不碰盘: 抽了几页就回几张图
vi.mock('../../src/main/services/grading/image-budget', () => ({
  loadPaperImageParts: vi.fn(async (_taskId: string, files: unknown[]) =>
    files.map(() => ({ type: 'image', data: 'AAA=', mimeType: 'image/jpeg' })),
  ),
}))

import {
  abortGrading,
  isGradingActive,
  regradePapers,
  startGrading,
} from '../../src/main/services/grading/grading-pipeline'
import type { GradingPaper, GradingTask } from '../../src/shared/types'

type Task = GradingTask
const state: { task: Task } = { task: null as unknown as Task }

const RUBRIC = [
  { id: 'q-1', title: '第 1 题', fullMark: 10, order: 1, referenceAnswer: '答案 42' },
  { id: 'q-2', title: '第 2 题', fullMark: 10, order: 2 },
]

function paperOf(id: string, studentName: string, graded = false): GradingPaper {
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

/** 摆一个日常作业任务(缺省: 就绪、没有量规、两份待批的卷) */
function resetTask(overrides: Partial<Task> = {}): void {
  state.task = {
    id: 'task-1',
    name: '作业',
    semester: 's',
    kind: 'homework',
    status: 'ready',
    gradingStrategy: 'fast',
    rubric: [],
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

/** 内存版服务层: 各写入真实改动 state.task,后续 getTask 读到的是改过的 */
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

const DRAFT_MARK = '每道小题单独一条'
const NOTES_MARK = '请写一段给老师看的讲评建议'
const SUMMARY_MARK = '请写一段给老师看的批完汇报'
const isDraft = (systemPrompt: string) => systemPrompt.includes(DRAFT_MARK)
const isNotes = (systemPrompt: string) => systemPrompt.includes(NOTES_MARK)
const isSummary = (systemPrompt: string) => systemPrompt.includes(SUMMARY_MARK)

const RUBRIC_REPLY = JSON.stringify({
  questions: [
    { title: '第 1 题', fullMark: 10, referenceAnswer: '答案 42' },
    { title: '第 2 题', fullMark: 10 },
  ],
})
const GRADE_REPLY = JSON.stringify({
  questions: [
    { questionId: 'q-1', score: 8 },
    { questionId: 'q-2', score: 10 },
  ],
})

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

/** 缺省脚本: 拟定 → 量规,批改 → 逐题分,讲评 → 一段话 */
const happyPath: Reply = (systemPrompt) => {
  if (isDraft(systemPrompt)) return RUBRIC_REPLY
  if (isNotes(systemPrompt)) return '第 1 题单位换算要多讲。'
  return GRADE_REPLY
}

/** 考试卷收尾的结果摘要不在这份用例的射程里: 一律回空(不落库) */
function replyWith(handler: Reply): void {
  mocks.completeGradingCall.mockImplementation(async (_model, ctx: { systemPrompt: string }) =>
    assistant(isSummary(ctx.systemPrompt) ? '' : handler(ctx.systemPrompt)),
  )
}

type Payload = {
  phase: string
  stage?: string
  error?: string
  prepare?: boolean
  aborted?: boolean
  gradedCount?: number
}
const progressOf = (phase: string): Payload[] =>
  mocks.sendToRenderer.mock.calls
    .map((call) => call[2] as Payload | undefined)
    .filter((p): p is Payload => p?.phase === phase)
const modelCalls = () =>
  mocks.completeGradingCall.mock.calls.map((call) => (call[1] as { systemPrompt: string }).systemPrompt)

/** 等批改作业收尾(最后一个进度事件是 done) */
async function untilDone(): Promise<void> {
  await vi.waitFor(() => expect(progressOf('done')).toHaveLength(1))
}

beforeEach(() => {
  vi.clearAllMocks()
  resetTask()
  configureModel()
  wireService()
  replyWith(happyPath)
})

describe('startGrading — 日常作业没有量规', () => {
  it('同步校验放行; 批改作业里先拟定标准,再按拟定的量规逐份批改', async () => {
    await startGrading('task-1', null)
    expect(mocks.gs.setStatus).toHaveBeenCalledWith('task-1', 'grading')
    await untilDone()

    expect(mocks.gs.saveAiDraftedRubric).toHaveBeenCalledTimes(1)
    expect(mocks.gs.saveAiDraftedRubric.mock.calls[0]?.[1].map((q: { title: string }) => q.title)).toEqual([
      '第 1 题',
      '第 2 题',
    ])
    // 调用顺序: 拟定一次,然后每份卷一次,最后一次是讲评建议
    expect(modelCalls().map((s) => (isDraft(s) ? 'draft' : isNotes(s) ? 'notes' : 'grade'))).toEqual([
      'draft',
      'grade',
      'grade',
      'notes',
    ])
    // 批改拿到的量规就是拟定的那份
    const gradePrompts = modelCalls().filter((s) => !isDraft(s) && !isNotes(s))
    expect(gradePrompts[0]).toContain('id: q-1 | 题目: 第 1 题')
    expect(mocks.gs.saveAiResult).toHaveBeenCalledTimes(2)
    expect(mocks.gs.setStatus).toHaveBeenCalledWith('task-1', 'review')
    // 进度里看得到「正在拟定标准」这一步
    expect(progressOf('stage').some((p) => p.stage === 'AI 正在拟定作业标准')).toBe(true)
  })

  it('日常作业批完不自动发布(调用方带了 autoPublish 也不发)', async () => {
    await startGrading('task-1', null, [], { autoPublish: true })
    await untilDone()
    expect(mocks.gs.publishTask).not.toHaveBeenCalled()
    expect(state.task.status).toBe('review')
  })

  it('考试卷照旧: 批完自动发布不受影响(回归锚)', async () => {
    resetTask({ kind: 'exam', rubric: RUBRIC, gradingStrategy: 'fast' })
    replyWith((s) => (isNotes(s) ? '' : GRADE_REPLY))
    await startGrading('task-1', null, [], { autoPublish: true })
    await untilDone()
    expect(mocks.gs.publishTask).toHaveBeenCalledTimes(1)
  })

  it('批完写讲评建议; 未交名单取自开批时给的名单', async () => {
    await startGrading('task-1', null, [{ name: '张三' }, { name: '李四' }, { name: '王五' }])
    await untilDone()
    expect(mocks.gs.saveHomeworkNotes).toHaveBeenCalledWith('task-1', '第 1 题单位换算要多讲。')
    const notesPrompt = modelCalls().find((s) => isNotes(s)) ?? ''
    expect(notesPrompt).toContain('王五')
    // 讲评只喂文字: 这次调用没有图
    const notesCall = mocks.completeGradingCall.mock.calls.find((c) => isNotes(c[1].systemPrompt))
    const parts = (notesCall?.[1] as { messages: Array<{ content: unknown }> }).messages[0]?.content
    expect(Array.isArray(parts) && parts.every((p) => p.type === 'text')).toBe(true)
  })

  it('已有量规的日常作业不拟定,直接批', async () => {
    resetTask({ rubric: RUBRIC })
    await startGrading('task-1', null)
    await untilDone()
    expect(mocks.gs.saveAiDraftedRubric).not.toHaveBeenCalled()
    expect(modelCalls().some((s) => isDraft(s))).toBe(false)
    expect(mocks.gs.saveAiResult).toHaveBeenCalledTimes(2)
  })

  it('讲评建议写不出来不影响批改结果,也不留下未处理的 Promise 拒绝', async () => {
    mocks.completeGradingCall.mockImplementation(async (_model, ctx: { systemPrompt: string }) => {
      if (isNotes(ctx.systemPrompt)) throw new Error('网络断了')
      return assistant(happyPath(ctx.systemPrompt))
    })
    // 讲评失败只能记日志: 要是异常漏出批改作业,主进程会收到未处理的拒绝
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      await startGrading('task-1', null)
      await untilDone()
      await new Promise((resolve) => setTimeout(resolve, 20))
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
    expect(unhandled).toEqual([])
    expect(mocks.gs.saveHomeworkNotes).not.toHaveBeenCalled()
    expect(mocks.gs.saveAiResult).toHaveBeenCalledTimes(2)
    expect(mocks.gs.setStatus).toHaveBeenCalledWith('task-1', 'review')
  })

  it('讲评建议是空话时不落库', async () => {
    replyWith((s) => (isNotes(s) ? '   ' : happyPath(s)))
    await startGrading('task-1', null)
    await untilDone()
    expect(mocks.gs.saveHomeworkNotes).not.toHaveBeenCalled()
  })
})

describe('startGrading — 拟定失败与中止', () => {
  it('考试卷没有量规仍然拒绝开批', async () => {
    resetTask({ kind: undefined })
    await expect(startGrading('task-1', null)).rejects.toThrow('量规为空,请先录入题目与评分标准')
    expect(isGradingActive('task-1')).toBe(false)
  })

  it('模型拟不出标准: 不批改,任务回到就绪,进度里带原因', async () => {
    replyWith(() => '看不清')
    await startGrading('task-1', null)
    await untilDone()

    expect(mocks.gs.saveAiDraftedRubric).not.toHaveBeenCalled()
    expect(mocks.gs.saveAiResult).not.toHaveBeenCalled()
    expect(mocks.gs.setStatus).toHaveBeenCalledWith('task-1', 'ready')
    expect(mocks.gs.setStatus).not.toHaveBeenCalledWith('task-1', 'review')
    const failed = progressOf('failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]?.prepare).toBe(true)
    expect(failed[0]?.error).toContain('不是有效 JSON')
    const done = progressOf('done')[0]
    expect(done?.prepare).toBe(true)
    expect(done?.error).toContain('不是有效 JSON')
    expect(done?.gradedCount).toBe(0)
    expect(isGradingActive('task-1')).toBe(false)
  })

  it('拟定途中被中止: 不写量规,任务回到就绪,不算拟定失败', async () => {
    mocks.completeGradingCall.mockImplementation(async (_model, ctx: { systemPrompt: string }) => {
      if (isDraft(ctx.systemPrompt)) {
        abortGrading('task-1')
        return { ...assistant(''), stopReason: 'aborted' }
      }
      return assistant(GRADE_REPLY)
    })
    await startGrading('task-1', null)
    await untilDone()
    expect(mocks.gs.saveAiDraftedRubric).not.toHaveBeenCalled()
    expect(mocks.gs.saveAiResult).not.toHaveBeenCalled()
    expect(mocks.gs.setStatus).toHaveBeenCalledWith('task-1', 'ready')
    const done = progressOf('done')[0]
    expect(done?.aborted).toBe(true)
    expect(done?.prepare).toBeUndefined()
  })

  it('一份卷都没有: 同步校验就拦下(不是拟定失败,是没有待批改的试卷)', async () => {
    resetTask({ papers: [] })
    await expect(startGrading('task-1', null)).rejects.toThrow('没有待批改的试卷')
    expect(modelCalls()).toEqual([])
  })
})

describe('regradePapers — 日常作业', () => {
  beforeEach(() => {
    resetTask({
      status: 'review',
      rubric: RUBRIC,
      rubricDraftedByAi: true,
      homeworkNotes: '上一轮的讲评建议',
      papers: [paperOf('paper-1', '张三', true), paperOf('paper-2', '李四', true)],
    })
  })

  it('重改结束后重写讲评建议', async () => {
    replyWith((s) => (isNotes(s) ? '重改后的讲评建议' : GRADE_REPLY))
    await regradePapers('task-1', ['paper-1'], null)
    await untilDone()
    expect(mocks.gs.saveHomeworkNotes).toHaveBeenCalledTimes(1)
    expect(mocks.gs.saveHomeworkNotes).toHaveBeenCalledWith('task-1', '重改后的讲评建议')
    expect(mocks.gs.setStatus).toHaveBeenCalledWith('task-1', 'review')
  })

  it('考试卷重改不写讲评建议(回归锚)', async () => {
    resetTask({
      kind: 'exam',
      status: 'review',
      rubric: RUBRIC,
      papers: [paperOf('paper-1', '张三', true), paperOf('paper-2', '李四', true)],
    })
    await regradePapers('task-1', ['paper-1'], null)
    await untilDone()
    expect(mocks.gs.saveHomeworkNotes).not.toHaveBeenCalled()
    expect(modelCalls().some((s) => isNotes(s))).toBe(false)
  })

  it('日常作业重改时量规仍为空(拟定从未成功): 拒绝重改', async () => {
    resetTask({ status: 'review', rubric: [], papers: [paperOf('paper-1', '张三', true)] })
    await expect(regradePapers('task-1', ['paper-1'], null)).rejects.toThrow('量规为空')
  })
})
