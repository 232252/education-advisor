// =============================================================
// batch 167 — grading/publish-task(发布链路此前零测试)
//
// 发布是数据写入最关键的路径:首次发布建考试 → 回填 examId 立即落盘 →
// 幽灵成绩对账清理 → 批量 upsert → 终态落盘。历史上修过三次(batch74/84/105),
// 但整段埋在 1000 行 service 里,没有任何测试。抽模块后依赖注入,这里用
// 内存任务 + mock 学业服务锁住契约:
//   1) 状态机:非 review/published 拒绝;无可发布成绩时带原因拒绝且不建考试;
//   2) 首次发布:createExam 只调一次,回填 examId 立即落盘(重试复用);
//   3) 重发布:不重复建考试,按 note 过滤清理"不在本次载荷"的幽灵成绩,
//      手工录入(无 note)不被连坐;
//   4) 终态:status=published + publishedExamId/Note/At,task 落盘;
//   5) upsert 抛错时不得把任务写成 published(锁释放、状态不变)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createExam: vi.fn(),
  getExamGrades: vi.fn(),
  removeGrades: vi.fn(),
  batchSetGrades: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '/tmp', isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('../../src/main/services/academic-service', () => ({
  academicService: {
    createExam: mocks.createExam,
    getExamGrades: mocks.getExamGrades,
    removeGrades: mocks.removeGrades,
    batchSetGrades: mocks.batchSetGrades,
  },
}))

import { createPublishStore } from '../../src/main/services/grading/publish-task'
import type { GradingTask } from '../../src/shared/types'

const NOTE = 'AI批改·月考一'

function taskFixture(overrides: Partial<GradingTask> = {}): GradingTask {
  return {
    id: 'grading-1',
    name: '月考一',
    semester: '2026-秋',
    status: 'review',
    createdAt: '2026-11-01T00:00:00.000Z',
    examDate: '2026-11-02',
    rubric: [{ id: 'q-1', title: '选择题', fullMark: 10, order: 1 }],
    papers: [
      {
        id: 'paper-1',
        studentName: '张三',
        ai: { questions: [{ questionId: 'q-1', score: 8 }], totalScore: 8 },
      },
      {
        id: 'paper-2',
        studentName: '李四',
        ai: { questions: [{ questionId: 'q-1', score: 9 }], totalScore: 9 },
      },
      { id: 'paper-3', studentName: null },
    ],
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  } as unknown as GradingTask
}

function makeStore(task: GradingTask) {
  // 落盘瞬间的快照(任务对象随后会被继续修改,不能事后读引用 —— 生产中落盘是
  // 序列化当时的 JSON,这里用 status 序列记录"每次落盘时的状态")
  const savedStatuses: string[] = []
  const savedExamIds: Array<string | undefined> = []
  const saveTask = vi.fn(async (_id: string, t: GradingTask) => {
    savedStatuses.push(String(t.status))
    savedExamIds.push(t.publishedExamId)
  })
  const withTaskLock = vi.fn(async <T>(_id: string, fn: () => Promise<T>) => fn())
  const getTask = vi.fn(async () => structuredClone(task))
  const store = createPublishStore({ getTask, saveTask, withTaskLock })
  return { store, saveTask, getTask, withTaskLock, task, savedStatuses, savedExamIds }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.createExam.mockResolvedValue({ id: 'exam-1' })
  mocks.getExamGrades.mockResolvedValue({})
  mocks.removeGrades.mockResolvedValue(1)
  mocks.batchSetGrades.mockResolvedValue(1)
})

describe('publishTask — 状态机与前置校验', () => {
  it('draft 态拒绝发布', async () => {
    const { store } = makeStore(taskFixture({ status: 'draft' }))
    await expect(store.publishTask('grading-1')).rejects.toThrow('不可发布')
    expect(mocks.createExam).not.toHaveBeenCalled()
  })

  it('没有可发布成绩:带原因拒绝,且不建考试、不写成绩', async () => {
    const { store } = makeStore(
      taskFixture({
        papers: [{ id: 'p1', studentName: null }, { id: 'p2', studentName: '王五' }],
      } as never),
    )
    await expect(store.publishTask('grading-1')).rejects.toThrow('没有可发布的成绩(未归组、未批改)')
    expect(mocks.createExam).not.toHaveBeenCalled()
    expect(mocks.batchSetGrades).not.toHaveBeenCalled()
  })
})

describe('publishTask — 首次发布', () => {
  it('建考试一次 + 回填 examId 立即落盘 + 终态落盘 + 成绩带 note', async () => {
    const { store, saveTask, savedStatuses, savedExamIds } = makeStore(taskFixture())
    const result = await store.publishTask('grading-1')

    expect(mocks.createExam).toHaveBeenCalledTimes(1)
    // 中间态(仅回填 examId)+ 终态各一次落盘
    expect(saveTask).toHaveBeenCalledTimes(2)
    expect(savedStatuses).toEqual(['review', 'published'])
    expect(savedExamIds[0]).toBe('exam-1')

    const recorded = (result as unknown as { task: GradingTask }).task
    expect(recorded.status).toBe('published')
    expect(recorded.publishedExamId).toBe('exam-1')
    expect(recorded.publishedNote).toBe(NOTE)
    expect(recorded.publishedAt).toBeTruthy()

    const written = mocks.batchSetGrades.mock.calls[0]?.[0] as Array<{
      studentName: string
      examId: string
      note: string
    }>
    expect(written.map((r) => r.studentName)).toEqual(['张三', '张三', '李四', '李四'])
    expect(written.every((r) => r.examId === 'exam-1' && r.note === NOTE)).toBe(true)
    expect(result.published).toBe(4)
    expect((result.skipped as Array<{ reason: string }>).map((s) => s.reason)).toContain('未归组')
  })
})

describe('publishTask — 重发布对账(幽灵成绩)', () => {
  it('复用同一考试,只清理"本任务 note 且不在本次载荷"的旧成绩', async () => {
    const { store } = makeStore(
      taskFixture({ status: 'published', publishedExamId: 'exam-1', publishedNote: NOTE } as never),
    )
    mocks.getExamGrades.mockResolvedValue({
      张三: [{ subjectId: '1.选择题', score: 8, note: NOTE }], // 在本次载荷 → 保留
      王五: [{ subjectId: '1.选择题', score: 3, note: NOTE }], // 已删卷 → 幽灵,清掉
      赵六: [{ subjectId: '1.选择题', score: 5 }], // 手工录入(无 note)→ 不得连坐
    })

    await store.publishTask('grading-1')

    expect(mocks.createExam).not.toHaveBeenCalled()
    expect(mocks.removeGrades).toHaveBeenCalledTimes(1)
    expect(mocks.removeGrades).toHaveBeenCalledWith('王五', 'exam-1', { note: NOTE })
  })

  it('published 态改名后重发布仍沿用首次 note(batch105 锚定)', async () => {
    const { store } = makeStore(
      taskFixture({
        name: '改名后的任务',
        status: 'published',
        publishedExamId: 'exam-1',
        publishedNote: NOTE,
      } as never),
    )
    await store.publishTask('grading-1')
    const written = mocks.batchSetGrades.mock.calls[0]?.[0] as Array<{ note: string }>
    expect(written.every((r) => r.note === NOTE)).toBe(true)
  })
})

describe('publishTask — 失败路径', () => {
  it('upsert 抛错:不写终态(任务不伪装已发布)', async () => {
    const { store, saveTask, savedStatuses } = makeStore(taskFixture())
    mocks.batchSetGrades.mockRejectedValueOnce(new Error('db locked'))
    await expect(store.publishTask('grading-1')).rejects.toThrow('db locked')
    // 只发生过"回填 examId"的中间落盘,没有终态落盘
    expect(saveTask).toHaveBeenCalledTimes(1)
    expect(savedStatuses).toEqual(['review'])
  })
})
