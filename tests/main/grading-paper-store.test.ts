// =============================================================
// batch 168 — grading/paper-store(身份/快照/复核,此前校验无直接测试)
//
// 抽出目的:三块"试卷级字段写入 + 密集校验"原本埋在 800 行 service 里:
//   - saveReview:batch103(评语类型)/batch132(元素级守卫)/未知题目/分数越界/
//     评分点下标越界 —— 校验最密,但此前没有直接测试;
//   - applyPaperSnapshot:回滚单份试卷(状态白名单 + 任务状态闸);
//   - savePaperIdentity:身份留痕(形状校验 + readAt 兜底)。
// 现依赖注入可纯内存测,本测试锁行为。
// =============================================================

import { describe, expect, it, vi } from 'vitest'
import { createPaperStore } from '../../src/main/services/grading/paper-store'
import type { GradingTask } from '../../src/shared/types'

function taskFixture(overrides: Partial<GradingTask> = {}): GradingTask {
  return {
    id: 'grading-1',
    name: '月考',
    semester: '2026-秋',
    status: 'review',
    rubric: [
      { id: 'q-1', title: '第一题', fullMark: 10, order: 1, presetMarks: [{ note: '步骤', points: 2 }] },
      { id: 'q-2', title: '第二题', fullMark: 5, order: 2 },
    ],
    papers: [
      {
        id: 'paper-1',
        studentName: '张三',
        status: 'graded',
        ai: { questions: [{ questionId: 'q-1', score: 8 }], totalScore: 8 },
      },
    ],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  } as unknown as GradingTask
}

function makeStore(task: GradingTask) {
  const saveTask = vi.fn(async (_id: string, _task: GradingTask) => {})
  const withTaskLock = vi.fn(async <T>(_id: string, fn: () => Promise<T>) => fn())
  const getTask = vi.fn(async () => structuredClone(task))
  const store = createPaperStore({ getTask, saveTask, withTaskLock })
  return { store, saveTask, withTaskLock, getTask }
}

describe('saveReview — 校验(历史 batch103/132 回归锚)', () => {
  const cases: Array<{ name: string; review: unknown; err: string }> = [
    { name: '总评语非字符串', review: { overallComment: 42 }, err: 'overallComment 必须是字符串' },
    {
      name: '逐题值为 null(容器守卫放行、元素级必须拦住)',
      review: { questions: { 'q-1': null } },
      err: '复核逐题必须是对象',
    },
    {
      name: '逐题值为数组',
      review: { questions: { 'q-1': [] } },
      err: '复核逐题必须是对象',
    },
    {
      name: '逐题评语非字符串',
      review: { questions: { 'q-1': { comment: {} } } },
      err: '逐题评语 comment 必须是字符串',
    },
    { name: '未知题目', review: { questions: { 'q-x': { score: 1 } } }, err: '复核含未知题目' },
    {
      name: '分数超满分',
      review: { questions: { 'q-1': { score: 11 } } },
      err: '复核分数越界',
    },
    {
      name: '分数为 NaN',
      review: { questions: { 'q-1': { score: Number.NaN } } },
      err: '复核分数越界',
    },
    {
      name: 'marks 非数组',
      review: { questions: { 'q-1': { marks: 3 } } },
      err: '复核 marks 必须是数组',
    },
    {
      name: '评分点下标越界(q-1 只有 1 个评分点)',
      review: { questions: { 'q-1': { marks: [0, 1] } } },
      err: '复核评分点下标越界',
    },
  ]

  for (const c of cases) {
    it(`拒绝:${c.name}`, async () => {
      const { store, saveTask } = makeStore(taskFixture())
      await expect(store.saveReview('grading-1', 'paper-1', c.review as never)).rejects.toThrow(
        c.err,
      )
      expect(saveTask).not.toHaveBeenCalled()
    })
  }

  it('正常落库:写入 reviewedAt 并保存', async () => {
    const { store, saveTask } = makeStore(taskFixture())
    const task = await store.saveReview('grading-1', 'paper-1', {
      overallComment: '整体不错',
      questions: { 'q-1': { score: 9, comment: '步骤少扣 1 分', marks: [0] } },
    } as never)
    expect(task.papers[0]?.review).toMatchObject({ overallComment: '整体不错' })
    expect(task.papers[0]?.review?.reviewedAt).toBeTruthy()
    expect(saveTask).toHaveBeenCalledTimes(1)
  })

  it('无 AI 结果的试卷 / 任务状态不对 → 拒绝', async () => {
    const noAi = makeStore(
      taskFixture({
        papers: [{ id: 'paper-1', studentName: '张三', status: 'pending' }],
      } as never),
    )
    await expect(noAi.store.saveReview('grading-1', 'paper-1', {} as never)).rejects.toThrow(
      '尚无 AI 结果',
    )

    const wrongStatus = makeStore(taskFixture({ status: 'grading' }))
    await expect(wrongStatus.store.saveReview('grading-1', 'paper-1', {} as never)).rejects.toThrow(
      '不可保存复核',
    )

    const { store } = makeStore(taskFixture())
    await expect(store.saveReview('grading-1', 'paper-x', {} as never)).rejects.toThrow(
      '试卷不存在',
    )
  })
})

describe('applySnapshot — 状态闸与写回', () => {
  it('非法试卷状态枚举拒绝;任务非 grading/review 拒绝', async () => {
    const { store } = makeStore(taskFixture())
    await expect(
      store.applySnapshot('grading-1', 'paper-1', { status: 'weird' as never }),
    ).rejects.toThrow('非法试卷状态')

    const wrongTask = makeStore(taskFixture({ status: 'draft' }))
    await expect(
      wrongTask.store.applySnapshot('grading-1', 'paper-1', { status: 'pending' }),
    ).rejects.toThrow('不可回滚试卷')
  })

  it('正常回滚:整体覆盖 paper 的批改字段并落盘', async () => {
    const { store, saveTask } = makeStore(taskFixture({ status: 'grading' }))
    const task = await store.applySnapshot('grading-1', 'paper-1', {
      status: 'pending',
      ai: undefined,
      error: '重批',
    })
    expect(task.papers[0]).toMatchObject({ status: 'pending', error: '重批' })
    expect(task.papers[0]?.ai).toBeUndefined()
    expect(saveTask).toHaveBeenCalledTimes(1)
  })
})

describe('saveIdentity — 形状校验与留痕', () => {
  it('缺字段 / 候选非字符串数组 拒绝', async () => {
    const { store, saveTask } = makeStore(taskFixture())
    await expect(store.saveIdentity('grading-1', 'paper-1', null as never)).rejects.toThrow(
      'identity 必须是对象',
    )
    await expect(
      store.saveIdentity('grading-1', 'paper-1', { name: '张三', number: 1 } as never),
    ).rejects.toThrow('identity.number 必须是字符串')
    await expect(
      store.saveIdentity('grading-1', 'paper-1', {
        name: '张三',
        number: '01',
        candidates: [1],
      } as never),
    ).rejects.toThrow('candidates 必须是字符串数组')
    expect(saveTask).not.toHaveBeenCalled()
  })

  it('正常留痕:readAt 缺省补当前时间,matched 有值才写入', async () => {
    const { store } = makeStore(taskFixture())
    const t1 = await store.saveIdentity('grading-1', 'paper-1', {
      name: '张三',
      number: '01',
      candidates: ['张三'],
    } as never)
    expect(t1.papers[0]?.identity?.readAt).toBeTruthy()
    expect(t1.papers[0]?.identity?.matched).toBeUndefined()

    const { store: s2 } = makeStore(taskFixture())
    const t2 = await s2.saveIdentity('grading-1', 'paper-1', {
      name: '张三',
      number: '01',
      candidates: ['张三'],
      matched: '张三',
      readAt: '2026-11-02T00:00:00.000Z',
    } as never)
    expect(t2.papers[0]?.identity).toMatchObject({
      matched: '张三',
      readAt: '2026-11-02T00:00:00.000Z',
    })
  })
})
