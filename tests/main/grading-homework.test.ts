// =============================================================
// 日常作业: AI 拟定评分标准 + 讲评建议(grading/homework)
//
// 背景: 日常作业往往没有量规(课本第几页、练习册几道题)。契约:
//   - 拟定标准 = 一次视觉调用: 最多 3 份学生作业(合计最多 8 页,首份尽量给全)
//     + 教师写的作业要求(可没有) → 题目与判定要点,落成量规(id 从 q-1 顺排);
//   - 解析走与样卷识别同一条容错阶梯; 题目数上限 40; 一条都没有算失败;
//   - 讲评建议 = 一次纯文本调用: 只喂按题统计与名单,不再送图; 空输出不落库。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  completeGradingCall: vi.fn(),
}))

vi.mock('electron', () => ({ app: { getPath: () => process.env.TEMP || '/tmp' } }))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: (...args: unknown[]) => mocks.completeGradingCall(...args),
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({ gradingService: {} }))

import {
  HOMEWORK_RUBRIC_MAX_QUESTIONS,
  HOMEWORK_RUBRIC_SAMPLE_PAGES,
  buildHomeworkNotesPrompt,
  buildHomeworkRubricPrompt,
  cleanHomeworkNotes,
  draftHomeworkRubric,
  generateHomeworkNotes,
  parseHomeworkRubricResponse,
  pickHomeworkSampleFiles,
} from '../../src/main/services/grading/homework'
import { buildHomeworkStats } from '../../src/shared/homework-summary'
import type { GradingPaper, GradingTask } from '../../src/shared/types'

const MODEL = {
  id: 'model-a',
  provider: 'prov-a',
  name: '视觉模型',
  api: 'openai-completions',
  input: ['text', 'image'],
  maxTokens: 8192,
}

/** 模型返回的 assistant 消息(只有文本) */
const assistantText = (text: string) => ({
  role: 'assistant',
  timestamp: 0,
  content: text ? [{ type: 'text', text }] : [],
  api: 'openai-completions',
  provider: 'prov-a',
  model: 'model-a',
  stopReason: 'stop',
})

const fileOf = (storedName: string) => ({
  name: storedName,
  storedName,
  mime: 'image/jpeg',
  bytes: 10,
})

function paperOf(id: string, pageCount: number, studentName: string | null = '张三'): GradingPaper {
  return {
    id,
    studentName,
    files: Array.from({ length: pageCount }, (_, i) => fileOf(`${id}-${i + 1}.jpg`)),
    uploadedAt: '2026-12-01T00:00:00.000Z',
    status: 'pending',
  } as GradingPaper
}

function taskOf(papers: GradingPaper[], brief?: string): GradingTask {
  return {
    id: 'grading-1',
    name: '作业',
    semester: 's',
    kind: 'homework',
    status: 'grading',
    rubric: [],
    papers,
    ...(brief ? { homeworkBrief: brief } : {}),
    createdAt: '',
    updatedAt: '',
  } as GradingTask
}

const IMAGE = { type: 'image' as const, data: 'AAA=', mimeType: 'image/jpeg' }

describe('buildHomeworkRubricPrompt', () => {
  it('有作业要求时写进去', () => {
    const prompt = buildHomeworkRubricPrompt('课本第 42 页 1–8 题')
    expect(prompt).toContain('课本第 42 页 1–8 题')
  })

  it('没有作业要求时不留空的「作业要求」段', () => {
    expect(buildHomeworkRubricPrompt()).not.toContain('作业要求:')
    expect(buildHomeworkRubricPrompt('   ')).not.toContain('作业要求:')
  })

  it('写明按小题拆、给判定要点、不抄学生作答、题目数上限与 JSON 格式', () => {
    const prompt = buildHomeworkRubricPrompt()
    expect(prompt).toContain('每道小题单独一条')
    expect(prompt).toContain('判定要点')
    expect(prompt).toContain('不要照抄学生的作答')
    expect(prompt).toContain(`不超过 ${HOMEWORK_RUBRIC_MAX_QUESTIONS} 条`)
    expect(prompt).toContain('{"questions":[{"title":"第 1 题"')
    expect(prompt).toContain('只输出 JSON')
  })

  it('提醒模型: 没有标准答案时以多数学生的作答与题目本身推定,并在要点里注明', () => {
    expect(buildHomeworkRubricPrompt()).toContain('多数学生')
    expect(buildHomeworkRubricPrompt()).toContain('AI 拟定')
  })
})

describe('parseHomeworkRubricResponse', () => {
  const RUBRIC_JSON = JSON.stringify({
    questions: [
      { title: '第 1 题', type: 'objective', fullMark: 10, referenceAnswer: '答案 42;单位换算正确' },
      { title: ' 第 2 题 ', type: 'subjective', fullMark: 20, referenceAnswer: '过程完整' },
    ],
  })

  it('落成量规: id 从 q-1 顺排、order 连号、判定要点进 referenceAnswer', () => {
    expect(parseHomeworkRubricResponse(RUBRIC_JSON)).toEqual([
      {
        id: 'q-1',
        title: '第 1 题',
        type: 'objective',
        fullMark: 10,
        referenceAnswer: '答案 42;单位换算正确',
        order: 1,
      },
      {
        id: 'q-2',
        title: '第 2 题',
        type: 'subjective',
        fullMark: 20,
        referenceAnswer: '过程完整',
        order: 2,
      },
    ])
  })

  it('整段被代码围栏包裹、前后带说明文字时都能解析', () => {
    const fenced = `\`\`\`json\n${RUBRIC_JSON}\n\`\`\``
    expect(parseHomeworkRubricResponse(fenced)).toHaveLength(2)
    expect(parseHomeworkRubricResponse(`好的，拟定如下：\n${RUBRIC_JSON}\n以上。`)).toHaveLength(2)
  })

  it('题名为空、重复的题目丢弃; 满分非法时给默认值; 题类非法时不写', () => {
    const parsed = parseHomeworkRubricResponse(
      JSON.stringify({
        questions: [
          { title: '   ', fullMark: 10 },
          { title: '第 1 题', fullMark: 'abc' },
          { title: '第 1 题', fullMark: 5 },
          { title: '第 2 题', fullMark: 0, type: 'essay' },
        ],
      }),
    )
    expect(parsed.map((q) => [q.title, q.fullMark, q.type, q.id])).toEqual([
      ['第 1 题', 10, undefined, 'q-1'],
      ['第 2 题', 10, undefined, 'q-2'],
    ])
  })

  it('题目超过上限时只留前面上限条', () => {
    const many = JSON.stringify({
      questions: Array.from({ length: HOMEWORK_RUBRIC_MAX_QUESTIONS + 5 }, (_, i) => ({
        title: `第 ${i + 1} 题`,
        fullMark: 1,
      })),
    })
    const parsed = parseHomeworkRubricResponse(many)
    expect(parsed).toHaveLength(HOMEWORK_RUBRIC_MAX_QUESTIONS)
    expect(parsed.at(-1)?.id).toBe(`q-${HOMEWORK_RUBRIC_MAX_QUESTIONS}`)
  })

  it('不是 JSON、缺 questions、一条题目都没有: 都算拟定失败', () => {
    expect(() => parseHomeworkRubricResponse('抱歉我看不懂')).toThrow('拟定输出不是有效 JSON')
    expect(() => parseHomeworkRubricResponse('{"items":[]}')).toThrow('没有拟定出任何题目')
    expect(() => parseHomeworkRubricResponse('{"questions":[{"title":" "}]}')).toThrow(
      '没有拟定出任何题目',
    )
  })
})

describe('pickHomeworkSampleFiles', () => {
  it('按卷的顺序取页, 最多 3 份卷、合计不超过页数上限', () => {
    const files = pickHomeworkSampleFiles(Array.from({ length: 6 }, (_, i) => paperOf(`p${i + 1}`, 2)))
    expect(files.map((f) => f.storedName)).toEqual([
      'p1-1.jpg',
      'p1-2.jpg',
      'p2-1.jpg',
      'p2-2.jpg',
      'p3-1.jpg',
      'p3-2.jpg',
    ])
    // 页数没到上限时,份数上限(3 份)才是刹车
    expect(HOMEWORK_RUBRIC_SAMPLE_PAGES).toBeGreaterThan(6)
  })

  it('首份卷尽量给全: 第一份页数多时先把它取完', () => {
    const files = pickHomeworkSampleFiles([paperOf('p1', 10), paperOf('p2', 2)])
    expect(files.map((f) => f.storedName)).toEqual(
      Array.from({ length: HOMEWORK_RUBRIC_SAMPLE_PAGES }, (_, i) => `p1-${i + 1}.jpg`),
    )
  })

  it('合计页数到上限就停', () => {
    const files = pickHomeworkSampleFiles([paperOf('p1', 5), paperOf('p2', 5), paperOf('p3', 1)])
    expect(files).toHaveLength(HOMEWORK_RUBRIC_SAMPLE_PAGES)
    // 第一份取全 5 页,第二份只取到上限为止
    expect(files.filter((f) => f.storedName.startsWith('p1-'))).toHaveLength(5)
    expect(files.at(-1)?.storedName).toBe(`p2-${HOMEWORK_RUBRIC_SAMPLE_PAGES - 5}.jpg`)
  })

  it('跳过没有文件的卷(空卷不占抽样名额); 没有可用的卷时给空数组; 不改入参', () => {
    // 空卷排在最前: 要是它占了名额,第三份有内容的卷就抽不到
    const papers = [paperOf('p0', 0), paperOf('p1', 1), paperOf('p2', 1), paperOf('p3', 1)]
    const snapshot = JSON.stringify(papers)
    expect(pickHomeworkSampleFiles(papers).map((f) => f.storedName)).toEqual([
      'p1-1.jpg',
      'p2-1.jpg',
      'p3-1.jpg',
    ])
    expect(pickHomeworkSampleFiles([paperOf('p0', 0)])).toEqual([])
    expect(JSON.stringify(papers)).toBe(snapshot)
  })

  it('有归属的卷排在认不出是谁的卷前面', () => {
    const files = pickHomeworkSampleFiles([paperOf('p1', 1, null), paperOf('p2', 1, '张三')])
    expect(files.map((f) => f.storedName)).toEqual(['p2-1.jpg', 'p1-1.jpg'])
  })
})

describe('draftHomeworkRubric', () => {
  // 读图替身: 抽了几页就回几张图(真实出口逐页读盘)
  const loadImages = vi.fn(async (_taskId: string, files: Array<{ storedName: string }>) =>
    files.map(() => IMAGE),
  )

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('取抽样作业的图与作业要求发一次调用, 返回落成的量规', async () => {
    mocks.completeGradingCall.mockResolvedValue(
      assistantText(JSON.stringify({ questions: [{ title: '第 1 题', fullMark: 5 }] })),
    )
    const task = taskOf([paperOf('p1', 2), paperOf('p2', 1)], '练习册第 12 页')
    const rubric = await draftHomeworkRubric(task, MODEL as never, 'k', undefined, { loadImages })

    expect(rubric).toEqual([
      { id: 'q-1', title: '第 1 题', type: undefined, fullMark: 5, referenceAnswer: undefined, order: 1 },
    ])
    // 读图只走注入的出口,拿到的正是抽样的那 3 页
    expect(loadImages).toHaveBeenCalledTimes(1)
    expect(loadImages.mock.calls[0]?.[0]).toBe('grading-1')
    expect(loadImages.mock.calls[0]?.[1].map((f: { storedName: string }) => f.storedName)).toEqual([
      'p1-1.jpg',
      'p1-2.jpg',
      'p2-1.jpg',
    ])
    const [calledModel, ctx, opts] = mocks.completeGradingCall.mock.calls[0] as [
      { id: string },
      { systemPrompt: string; messages: Array<{ content: unknown }> },
      { apiKey: string; maxTokens: number },
    ]
    expect(calledModel.id).toBe('model-a')
    expect(opts.apiKey).toBe('k')
    expect(ctx.systemPrompt).toContain('练习册第 12 页')
    const parts = ctx.messages[0]?.content as Array<{ type: string }>
    expect(parts.filter((p) => p.type === 'image')).toHaveLength(3)
  })

  it('输出上限按模型上限钳制', async () => {
    mocks.completeGradingCall.mockResolvedValue(
      assistantText(JSON.stringify({ questions: [{ title: '第 1 题', fullMark: 5 }] })),
    )
    await draftHomeworkRubric(taskOf([paperOf('p1', 1)]), { ...MODEL, maxTokens: 1000 } as never, 'k', undefined, {
      loadImages,
    })
    expect(mocks.completeGradingCall.mock.calls[0]?.[2].maxTokens).toBe(1000)
  })

  it('没有可用来拟定的作业时直接报错,不调模型', async () => {
    await expect(
      draftHomeworkRubric(taskOf([]), MODEL as never, 'k', undefined, { loadImages }),
    ).rejects.toThrow('没有可用来拟定标准的作业')
    expect(mocks.completeGradingCall).not.toHaveBeenCalled()
  })

  it('模型输出不可用时把失败原因抛给调用方', async () => {
    mocks.completeGradingCall.mockResolvedValue(assistantText('看不清'))
    await expect(
      draftHomeworkRubric(taskOf([paperOf('p1', 1)]), MODEL as never, 'k', undefined, { loadImages }),
    ).rejects.toThrow('不是有效 JSON')
  })

  it('已中止时抛「已中止」', async () => {
    mocks.completeGradingCall.mockResolvedValue({ ...assistantText(''), stopReason: 'aborted' })
    await expect(
      draftHomeworkRubric(taskOf([paperOf('p1', 1)]), MODEL as never, 'k', undefined, { loadImages }),
    ).rejects.toThrow('已中止')
  })
})

const STATS_TASK = taskOf([
  {
    ...paperOf('p1', 1, '张三'),
    status: 'graded',
    ai: {
      questions: [
        { questionId: 'q-1', score: 10 },
        { questionId: 'q-2', score: 3 },
      ],
      totalScore: 13,
      model: { provider: 'p', model: 'm' },
      finishedAt: '',
    },
  },
  {
    ...paperOf('p2', 1, '李四'),
    status: 'graded',
    ai: {
      questions: [
        { questionId: 'q-1', score: 0 },
        { questionId: 'q-2', score: 10 },
      ],
      totalScore: 10,
      model: { provider: 'p', model: 'm' },
      finishedAt: '',
    },
  },
])
STATS_TASK.rubric = [
  { id: 'q-1', title: '第 1 题', fullMark: 10, order: 1 },
  { id: 'q-2', title: '第 2 题', fullMark: 10, order: 2 },
]

describe('buildHomeworkNotesPrompt', () => {
  it('把按题情况、未交名单、订正清单与作业要求写给模型,并要求简短', () => {
    const stats = buildHomeworkStats(STATS_TASK, ['张三', '李四', '王五'])
    const prompt = buildHomeworkNotesPrompt(stats, '课本第 42 页')
    expect(prompt).toContain('第 1 题')
    expect(prompt).toContain('第 2 题')
    expect(prompt).toContain('王五')
    expect(prompt).toContain('张三')
    expect(prompt).toContain('课本第 42 页')
    expect(prompt).toContain('讲评')
    expect(prompt).toContain('200 字以内')
  })

  it('没有未交、没有订正时如实写「无」,不留会误导模型的空段', () => {
    const prompt = buildHomeworkNotesPrompt(
      buildHomeworkStats(
        taskOf([
          {
            ...paperOf('p1', 1, '张三'),
            status: 'graded',
            ai: {
              questions: [
                { questionId: 'q-1', score: 10 },
                { questionId: 'q-2', score: 10 },
              ],
              totalScore: 20,
              model: { provider: 'p', model: 'm' },
              finishedAt: '',
            },
          },
        ]),
        ['张三'],
      ),
    )
    expect(prompt).toContain('未交: 无')
    expect(prompt).toContain('订正: 无')
    // 没写作业要求时不出现空的作业要求段
    expect(prompt).not.toContain('作业要求:')
  })

  it('没有名单时写「未统计(没有名单)」,不让模型以为全班都交了', () => {
    const prompt = buildHomeworkNotesPrompt(buildHomeworkStats(STATS_TASK, []))
    expect(prompt).toContain('未交: 未统计(没有名单)')
    expect(prompt).not.toContain('未交: 无')
  })
})

describe('cleanHomeworkNotes', () => {
  it('去首尾空白与围栏, 空输出给空串', () => {
    expect(cleanHomeworkNotes('  先讲第 2 题。\n')).toBe('先讲第 2 题。')
    expect(cleanHomeworkNotes('```\n先讲第 2 题。\n```')).toBe('先讲第 2 题。')
    expect(cleanHomeworkNotes('   ')).toBe('')
  })

  it('过长时截断,不把模型的长篇大论原样塞进任务', () => {
    const long = '字'.repeat(2000)
    const out = cleanHomeworkNotes(long)
    expect(out.length).toBeLessThanOrEqual(620)
    expect(out.startsWith('字'.repeat(500))).toBe(true)
  })
})

describe('generateHomeworkNotes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('只发文字(不送图), 返回清洗后的讲评建议', async () => {
    mocks.completeGradingCall.mockResolvedValue(assistantText(' 第 2 题单位换算是共性问题。 '))
    const notes = await generateHomeworkNotes(STATS_TASK, ['张三', '李四', '王五'], MODEL as never, 'k')
    expect(notes).toBe('第 2 题单位换算是共性问题。')
    const ctx = mocks.completeGradingCall.mock.calls[0]?.[1] as {
      systemPrompt: string
      messages: Array<{ content: unknown }>
    }
    const parts = ctx.messages[0]?.content as Array<{ type: string }>
    expect(parts.every((p) => p.type === 'text')).toBe(true)
    expect(ctx.systemPrompt).toContain('讲评')
  })

  it('模型空输出时给空串(调用方据此不落库)', async () => {
    mocks.completeGradingCall.mockResolvedValue(assistantText('   '))
    const notes = await generateHomeworkNotes(STATS_TASK, [], MODEL as never, 'k')
    expect(notes).toBe('')
  })

  it('没有名单时(重改那条路)告诉模型「未交未统计」,不说「未交: 无」', async () => {
    mocks.completeGradingCall.mockResolvedValue(assistantText('先讲第 2 题。'))
    await generateHomeworkNotes(STATS_TASK, [], MODEL as never, 'k')
    const ctx = mocks.completeGradingCall.mock.calls[0]?.[1] as { systemPrompt: string }
    expect(ctx.systemPrompt).toContain('未交: 未统计(没有名单)')
    expect(ctx.systemPrompt).not.toContain('未交: 无')
  })

  it('调用失败把错误抛给调用方(由批改链路决定是否阻断)', async () => {
    mocks.completeGradingCall.mockRejectedValue(new Error('网络断了'))
    await expect(generateHomeworkNotes(STATS_TASK, [], MODEL as never, 'k')).rejects.toThrow(
      '网络断了',
    )
  })
})
