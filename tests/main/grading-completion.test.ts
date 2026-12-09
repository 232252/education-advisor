// =============================================================
// grading/completion — 批完汇报的拼装(纯函数)与下发
//
// 契约:
//   - 汇报载荷从「收尾后的任务 + 这一轮的计数」拼: 状态、发布与否都是已定下来的;
//   - 标题与「需要你处理」清单按数据拼, 不等模型; 一段话没写出来就不带;
//   - 结果摘要的提示词只给统计数字(生效分: 教师覆盖优先), 不给任何学生姓名、不送图;
//   - 下发 = 先发事件给页面, 窗口不在前台再弹桌面通知; 两步各自兜错, 不向上抛。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const mocks = await vi.hoisted(() => ({
  sendToRenderer: vi.fn(),
  isFocused: vi.fn(),
  toast: vi.fn(),
  reveal: vi.fn(),
  completeGradingCall: vi.fn(),
}))

vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('../../src/main/ipc/broadcast', () => ({
  sendToRenderer: (...args: unknown[]) => mocks.sendToRenderer(...args),
}))
vi.mock('../../src/main/services/desktop-notify', () => ({
  isAnyWindowFocused: (...args: unknown[]) => mocks.isFocused(...args),
  showDesktopNotification: (...args: unknown[]) => mocks.toast(...args),
  revealWindow: (...args: unknown[]) => mocks.reveal(...args),
}))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: (...args: unknown[]) => mocks.completeGradingCall(...args),
  resetGradingDshRuntime: () => {},
}))

import {
  buildCompletedEvent,
  buildCompletionHeadline,
  buildExamSummaryFacts,
  buildExamSummaryPrompt,
  cleanCompletionSummary,
  COMPLETION_SUMMARY_MAX_CHARS,
  describeAttention,
  emitGradingCompleted,
  generateExamSummary,
} from '../../src/main/services/grading/completion'
import { IPC_GRADING_COMPLETED } from '../../src/shared/ipc-channels'
import type { GradingCompletedEvent, GradingPaper, GradingTask } from '../../src/shared/types'

const RUBRIC = [
  { id: 'q-1', title: '第 1 题', fullMark: 10, order: 1 },
  { id: 'q-2', title: '第 2 题', fullMark: 10, order: 2 },
]

function gradedPaper(
  id: string,
  studentName: string,
  q1: number,
  q2: number,
  extra: Partial<GradingPaper> = {},
): GradingPaper {
  return {
    id,
    studentName,
    files: [{ name: `${id}.jpg`, storedName: `${id}.jpg`, mime: 'image/jpeg', bytes: 10 }],
    uploadedAt: '',
    status: 'graded',
    ai: {
      questions: [
        { questionId: 'q-1', score: q1 },
        { questionId: 'q-2', score: q2 },
      ],
      totalScore: q1 + q2,
      model: { provider: 'p', model: 'm' },
      finishedAt: '',
    },
    ...extra,
  }
}

function pendingPaper(id: string, studentName: string | null): GradingPaper {
  return {
    id,
    studentName,
    files: [{ name: `${id}.jpg`, storedName: `${id}.jpg`, mime: 'image/jpeg', bytes: 10 }],
    uploadedAt: '',
    status: 'pending',
  }
}

function taskOf(papers: GradingPaper[], extra: Partial<GradingTask> = {}): GradingTask {
  return {
    id: 'task-1',
    name: '九班专题',
    semester: 's',
    status: 'review',
    rubric: RUBRIC,
    papers,
    createdAt: '',
    updatedAt: '',
    ...extra,
  } as GradingTask
}

// ===== 结果摘要所依据的统计 =====

describe('buildExamSummaryFacts', () => {
  it('按生效分统计: 整体(份数/平均/最高/最低)与逐题(平均/没得满分的人数)', () => {
    const facts = buildExamSummaryFacts(
      taskOf([
        gradedPaper('p-1', '张三', 8, 10),
        gradedPaper('p-2', '李四', 5, 9),
        // 教师把第 1 题改成了满分: 统计跟着生效分走
        gradedPaper('p-3', '王五', 8, 10, {
          review: { questions: { 'q-1': { score: 10 } }, reviewedAt: '' },
        }),
      ]),
    )
    expect(facts).toEqual({
      graded: 3,
      failed: 0,
      unrecognized: 0,
      lowConfidence: 0,
      disputed: 0,
      fullMarks: 20,
      average: 17.3,
      highest: 20,
      lowest: 14,
      questions: [
        { title: '第 1 题', fullMark: 10, graded: 3, average: 7.7, notFull: 2 },
        { title: '第 2 题', fullMark: 10, graded: 3, average: 9.7, notFull: 1 },
      ],
    })
  })

  it('没批的卷不算进平均; 需要教师处理的四类照 collectGradingAttention 的口径带上', () => {
    const facts = buildExamSummaryFacts(
      taskOf([
        gradedPaper('p-1', '张三', 10, 10),
        pendingPaper('p-2', '李四'),
        { ...pendingPaper('p-3', '赵六'), status: 'failed' },
        { ...pendingPaper('p-4', null), identity: { name: '张五', number: '', candidates: [], readAt: '' } },
      ]),
    )
    expect(facts.graded).toBe(1)
    expect(facts.failed).toBe(1)
    expect(facts.unrecognized).toBe(1)
    expect(facts.average).toBe(20)
    expect(facts.highest).toBe(20)
    expect(facts.lowest).toBe(20)
  })

  it('一份都没批: 没有平均/最高/最低这三个字段', () => {
    const facts = buildExamSummaryFacts(taskOf([pendingPaper('p-1', '张三')]))
    expect(facts.graded).toBe(0)
    expect('average' in facts).toBe(false)
    expect('highest' in facts).toBe(false)
    expect('lowest' in facts).toBe(false)
    expect(facts.questions.map((q) => q.graded)).toEqual([0, 0])
  })

  it('量规里有一题读不出分数的卷不进整体统计(与发布的门槛同口径)', () => {
    const partial = gradedPaper('p-1', '张三', 8, 10)
    partial.ai = {
      questions: [{ questionId: 'q-1', score: 8 }],
      totalScore: 8,
      model: { provider: 'p', model: 'm' },
      finishedAt: '',
    }
    const facts = buildExamSummaryFacts(taskOf([partial, gradedPaper('p-2', '李四', 6, 8)]))
    expect(facts.graded).toBe(1)
    expect(facts.average).toBe(14)
    // 读得出的那道题照常计入
    expect(facts.questions[0]).toMatchObject({ graded: 2, notFull: 2 })
    expect(facts.questions[1]).toMatchObject({ graded: 1, notFull: 1 })
  })

  it('容器守卫: papers 不是数组、含坏元素、量规含 null 时都不抛', () => {
    const broken = taskOf([null, 3, gradedPaper('p-1', '张三', 8, 10)] as unknown as GradingPaper[], {
      rubric: [null, ...RUBRIC] as unknown as GradingTask['rubric'],
    })
    expect(() => buildExamSummaryFacts(broken)).not.toThrow()
    expect(buildExamSummaryFacts(broken).graded).toBe(1)
    expect(buildExamSummaryFacts(taskOf(undefined as unknown as GradingPaper[])).graded).toBe(0)
  })
})

describe('buildExamSummaryPrompt', () => {
  it('只给统计: 整体、需要老师处理的卷、逐题情况, 以及写法要求', () => {
    const facts = {
      graded: 3,
      failed: 1,
      unrecognized: 1,
      lowConfidence: 0,
      disputed: 2,
      fullMarks: 20,
      average: 17.3,
      highest: 20,
      lowest: 14,
      questions: [
        { title: '第 1 题', fullMark: 10, graded: 3, average: 7.7, notFull: 2 },
        { title: '第 2 题', fullMark: 10, graded: 3, average: 9.7, notFull: 1 },
      ],
    }
    const prompt = buildExamSummaryPrompt(facts)
    expect(prompt).toContain('已批 3 份(满分 20 分), 平均 17.3 分, 最高 20 分, 最低 14 分')
    expect(prompt).toContain('1. 第 1 题: 满分 10 分, 平均 7.7 分, 2 人没得满分')
    expect(prompt).toContain('2. 第 2 题: 满分 10 分, 平均 9.7 分, 1 人没得满分')
    expect(prompt).toContain('需要老师处理: 1 份没认出是谁的、1 份批改失败、2 份双评分歧')
    expect(prompt).not.toContain('把握低')
    expect(prompt).toContain('三到五句')
    expect(prompt).toContain('不要标题、不要列表、不要 markdown')
    // 把握低的题也在清单里(清单顺序与 describeAttention 一致)
    expect(buildExamSummaryPrompt({ ...facts, lowConfidence: 2 })).toContain(
      '需要老师处理: 1 份没认出是谁的、1 份批改失败、2 份有把握低的题、2 份双评分歧',
    )
  })

  it('没有要处理的卷时不提「需要老师处理」; 没批出结果时不编平均分', () => {
    const clean = buildExamSummaryPrompt({
      graded: 2,
      failed: 0,
      unrecognized: 0,
      lowConfidence: 0,
      disputed: 0,
      fullMarks: 20,
      average: 18,
      highest: 20,
      lowest: 16,
      questions: [{ title: '第 1 题', fullMark: 10, graded: 2, average: 9, notFull: 1 }],
    })
    expect(clean).toContain('已批 2 份(满分 20 分), 平均 18 分, 最高 20 分, 最低 16 分')
    // 写法要求里有一句「最后提醒还有哪些卷需要老师处理」, 所以只看带冒号的清单行
    expect(clean).not.toContain('需要老师处理:')

    const empty = buildExamSummaryPrompt({
      graded: 0,
      failed: 2,
      unrecognized: 0,
      lowConfidence: 0,
      disputed: 0,
      fullMarks: 20,
      questions: [],
    })
    expect(empty).toContain('已批 0 份(满分 20 分)。')
    expect(empty).not.toMatch(/, 平均 [\d.]+ 分/)
    expect(empty).not.toContain('按题情况')
  })
})

// ===== 落库前清洗 =====

describe('cleanCompletionSummary', () => {
  it('去首尾空白; 整段围栏剥掉; 过长截断', () => {
    expect(cleanCompletionSummary('  整体不错。\n')).toBe('整体不错。')
    expect(cleanCompletionSummary('```\n整体不错。\n```')).toBe('整体不错。')
    expect(cleanCompletionSummary('   ')).toBe('')
    const out = cleanCompletionSummary('长'.repeat(COMPLETION_SUMMARY_MAX_CHARS + 50))
    expect(out).toBe(`${'长'.repeat(COMPLETION_SUMMARY_MAX_CHARS)}…`)
  })
})

// ===== 一次纯文本调用 =====

describe('generateExamSummary', () => {
  const model = { id: 'model-a', provider: 'prov-a', name: '视觉模型', input: ['text', 'image'], maxTokens: 8192 } as never

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('只喂一段文字(不送图), 输出清洗后返回', async () => {
    mocks.completeGradingCall.mockImplementation(async () => ({
      role: 'assistant',
      timestamp: 0,
      content: [{ type: 'text', text: '```\n整体不错。\n```' }],
      stopReason: 'stop',
    }))
    const out = await generateExamSummary(taskOf([gradedPaper('p-1', '张三', 8, 10)]), model, 'k')
    expect(out).toBe('整体不错。')
    const [calledModel, ctx, opts] = mocks.completeGradingCall.mock.calls[0] ?? []
    expect(calledModel).toBe(model)
    expect(ctx.systemPrompt).toContain('已批 1 份')
    const parts = (ctx as { messages: Array<{ content: unknown }> }).messages[0]?.content
    expect(Array.isArray(parts) && parts.every((p) => p.type === 'text')).toBe(true)
    expect(opts).toMatchObject({ apiKey: 'k', maxTokens: 1024 })
  })

  it('模型输出被中止 → 抛「已中止」(调用方按中止处理, 不落库)', async () => {
    mocks.completeGradingCall.mockImplementation(async () => ({
      role: 'assistant',
      timestamp: 0,
      content: [{ type: 'text', text: '写了一半' }],
      stopReason: 'aborted',
    }))
    await expect(
      generateExamSummary(taskOf([gradedPaper('p-1', '张三', 8, 10)]), model, 'k'),
    ).rejects.toThrow('已中止')
  })
})

// ===== 汇报载荷与标题 =====

describe('buildCompletedEvent', () => {
  const base = { gradedCount: 2, failedCount: 0, aborted: false, heldBack: false }

  it('考试卷: 状态取收尾后的任务, 一段话取 completionSummary', () => {
    const event = buildCompletedEvent({
      ...base,
      task: taskOf([gradedPaper('p-1', '张三', 8, 10), gradedPaper('p-2', '李四', 5, 9)], {
        status: 'published',
        completionSummary: '整体不错。',
      }),
    })
    expect(event).toEqual({
      taskId: 'task-1',
      taskName: '九班专题',
      kind: 'exam',
      status: 'published',
      gradedCount: 2,
      failedCount: 0,
      aborted: false,
      published: true,
      heldBack: false,
      attention: { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 },
      summary: '整体不错。',
    })
  })

  it('日常作业: 一段话取讲评建议; 没写出来就不带 summary', () => {
    const homework = taskOf([gradedPaper('p-1', '张三', 8, 10)], { kind: 'homework' })
    const withNotes = buildCompletedEvent({
      ...base,
      gradedCount: 1,
      task: { ...homework, homeworkNotes: '第 1 题要多讲。' },
    })
    expect(withNotes.kind).toBe('homework')
    expect(withNotes.summary).toBe('第 1 题要多讲。')
    const withoutNotes = buildCompletedEvent({ ...base, gradedCount: 1, task: homework })
    expect('summary' in withoutNotes).toBe(false)
  })

  it('需要教师处理的卷按 collectGradingAttention 带上; 没能开始批改的原因带 error; 被拦下原样带 heldBack', () => {
    const event = buildCompletedEvent({
      gradedCount: 0,
      failedCount: 0,
      aborted: false,
      heldBack: true,
      error: '模型没拟出标准',
      task: taskOf(
        [
          { ...pendingPaper('p-1', null), identity: { name: '张五', number: '12', candidates: ['张三'], readAt: '' } },
          { ...pendingPaper('p-2', '李四'), status: 'failed' },
        ],
        { status: 'ready' },
      ),
    })
    expect(event.status).toBe('ready')
    expect(event.heldBack).toBe(true)
    expect(event.error).toBe('模型没拟出标准')
    expect(event.attention).toEqual({
      unrecognized: [{ paperId: 'p-1', name: '张五', number: '12', candidates: ['张三'] }],
      failed: 1,
      lowConfidence: 0,
      disputed: 0,
      total: 2,
    })
  })

  it('没有原因时不带 error 字段; 任务已是发布态时 published 跟着状态走', () => {
    const event = buildCompletedEvent({
      ...base,
      task: taskOf([gradedPaper('p-1', '张三', 8, 10)], { status: 'published' }),
    })
    expect('error' in event).toBe(false)
    expect(event.published).toBe(true)
  })
})

describe('describeAttention / buildCompletionHeadline', () => {
  const none = { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 }
  const eventOf = (extra: Partial<GradingCompletedEvent>): GradingCompletedEvent => ({
    taskId: 'task-1',
    taskName: '九班专题',
    kind: 'exam',
    status: 'review',
    gradedCount: 28,
    failedCount: 0,
    aborted: false,
    published: false,
    heldBack: false,
    attention: none,
    ...extra,
  })

  it('四类按固定顺序拼, 没有的那类不出现', () => {
    expect(describeAttention(none)).toBe('')
    expect(
      describeAttention({
        unrecognized: [
          { paperId: 'p-1', name: '', number: '', candidates: [] },
          { paperId: 'p-2', name: '', number: '', candidates: [] },
        ],
        failed: 3,
        lowConfidence: 0,
        disputed: 1,
        total: 6,
      }),
    ).toBe('2 份没认出、3 份批改失败、1 份双评分歧')
    expect(describeAttention({ ...none, lowConfidence: 1, total: 1 })).toBe('1 份有把握低的题')
  })

  it('全都批好: 发布了说已发布, 没发布说等你复核', () => {
    expect(buildCompletionHeadline(eventOf({ published: true }))).toBe(
      '「九班专题」批完了:28 份全部批好,成绩已发布',
    )
    expect(buildCompletionHeadline(eventOf({}))).toBe('「九班专题」批完了:28 份全部批好,等你复核')
  })

  it('有需要教师处理的卷: 说几份、都是什么; 被拦下没发布的说「先不发布」', () => {
    const attention = {
      unrecognized: [{ paperId: 'p-1', name: '张五', number: '', candidates: ['张三'] }],
      failed: 2,
      lowConfidence: 0,
      disputed: 0,
      total: 3,
    }
    expect(buildCompletionHeadline(eventOf({ attention, heldBack: true }))).toBe(
      '「九班专题」批完了:已批 28 份,3 份需要你看(1 份没认出、2 份批改失败),先不发布',
    )
    // 手工流程本来就不自动发布: 不说「先不发布」
    expect(buildCompletionHeadline(eventOf({ attention }))).toBe(
      '「九班专题」批完了:已批 28 份,3 份需要你看(1 份没认出、2 份批改失败),等你复核',
    )
    // 只有一份也算「有」: 门槛是有, 不是多于一份
    expect(
      buildCompletionHeadline(
        eventOf({ attention: { ...none, lowConfidence: 1, total: 1 }, heldBack: true }),
      ),
    ).toBe('「九班专题」批完了:已批 28 份,1 份需要你看(1 份有把握低的题),先不发布')
  })

  it('日常作业不提发布与复核', () => {
    expect(buildCompletionHeadline(eventOf({ kind: 'homework' }))).toBe('「九班专题」批完了:28 份全部批好')
  })

  it('中止 / 没批出结果 / 没能开始批改', () => {
    expect(buildCompletionHeadline(eventOf({ aborted: true, gradedCount: 2 }))).toBe(
      '「九班专题」的批改已中止:已批 2 份',
    )
    expect(
      buildCompletionHeadline(eventOf({ gradedCount: 0, failedCount: 2, status: 'ready', heldBack: false })),
    ).toBe('「九班专题」没有批出结果:2 份批改失败')
    expect(buildCompletionHeadline(eventOf({ gradedCount: 0, status: 'ready' }))).toBe(
      '「九班专题」没有批出结果:没有可批的试卷',
    )
    expect(buildCompletionHeadline(eventOf({ error: '模型没拟出标准' }))).toBe(
      '「九班专题」没能开始批改:模型没拟出标准',
    )
  })
})

// ===== 下发 =====

describe('emitGradingCompleted', () => {
  const event: GradingCompletedEvent = {
    taskId: 'task-1',
    taskName: '九班专题',
    kind: 'exam',
    status: 'published',
    gradedCount: 2,
    failedCount: 0,
    aborted: false,
    published: true,
    heldBack: false,
    attention: { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 },
    summary: '整体不错,第 1 题要多讲。',
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('事件总是发给页面(grading:completed); 窗口不在前台再弹桌面通知', () => {
    mocks.isFocused.mockReturnValue(false)
    emitGradingCompleted(null, event)
    expect(mocks.sendToRenderer).toHaveBeenCalledWith(null, IPC_GRADING_COMPLETED, event)
    expect(mocks.toast).toHaveBeenCalledTimes(1)
    expect(mocks.toast).toHaveBeenCalledWith({
      title: '「九班专题」批完了:2 份全部批好,成绩已发布',
      body: '整体不错,第 1 题要多讲。',
      onClick: expect.any(Function),
    })
  })

  it('窗口在前台: 只发事件, 不弹桌面通知(教师正盯着页面)', () => {
    mocks.isFocused.mockReturnValue(true)
    emitGradingCompleted(null, event)
    expect(mocks.sendToRenderer).toHaveBeenCalledTimes(1)
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  it('点桌面通知 → 把发事件用的那个窗口叫到前面(没有窗口就把 null 交过去,由 revealWindow 兜住)', () => {
    mocks.isFocused.mockReturnValue(false)
    const win = { show: vi.fn(), focus: vi.fn(), isDestroyed: () => false }
    emitGradingCompleted(win as unknown as BrowserWindow, event)
    const { onClick } = mocks.toast.mock.calls[0]?.[0] as { onClick: () => void }
    onClick()
    expect(mocks.reveal).toHaveBeenCalledWith(win)

    emitGradingCompleted(null, event)
    const noWindow = mocks.toast.mock.calls[1]?.[0] as { onClick: () => void }
    noWindow.onClick()
    expect(mocks.reveal).toHaveBeenCalledWith(null)
  })

  it('发事件抛错: 不向上抛, 桌面通知照弹; 桌面通知抛错: 也不向上抛', () => {
    mocks.isFocused.mockReturnValue(false)
    mocks.sendToRenderer.mockImplementation(() => {
      throw new Error('页面连接断了')
    })
    expect(() => emitGradingCompleted(null, event)).not.toThrow()
    expect(mocks.toast).toHaveBeenCalledTimes(1)

    mocks.sendToRenderer.mockImplementation(() => {})
    mocks.toast.mockImplementation(() => {
      throw new Error('通知服务不可用')
    })
    expect(() => emitGradingCompleted(null, event)).not.toThrow()
    expect(mocks.sendToRenderer).toHaveBeenCalledTimes(2)
  })
})
