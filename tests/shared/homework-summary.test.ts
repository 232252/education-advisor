// =============================================================
// 日常作业汇总 — buildHomeworkStats(纯函数,主进程与渲染层共用)
// 口径:
//   - 已交 = 有归属学生且有扫描件(同一学生多份只算一个人);
//   - 未交 = 名单里没有作业的学生(名单由调用方给,没给就不报未交);
//   - 按题 = 只数有 AI 结果的卷,生效分与发布/汇总同口径(教师覆盖优先);
//   - 订正清单 = 有没得满分题的学生及题号,全对的不出现;
//   - 容器守卫: 历史损坏 JSON(papers 非数组、量规含 null)不得抛。
// =============================================================

import { describe, expect, it } from 'vitest'
import { buildHomeworkStats } from '../../src/shared/homework-summary'
import type { GradingPaper, GradingTask } from '../../src/shared/types'

const RUBRIC = [
  { id: 'q-1', title: '第 1 题', fullMark: 10, order: 1 },
  { id: 'q-2', title: '第 2 题', fullMark: 10, order: 2 },
]

function paperOf(
  id: string,
  studentName: string | null,
  scores: Array<number | null> | null,
  opts: { status?: GradingPaper['status']; review?: GradingPaper['review'] } = {},
): GradingPaper {
  const valid = (scores ?? []).filter((s): s is number => s !== null)
  return {
    id,
    studentName,
    files: [{ name: `${id}.jpg`, storedName: `${id}.jpg`, mime: 'image/jpeg', bytes: 10 }],
    uploadedAt: '2026-12-01T00:00:00.000Z',
    status: opts.status ?? (scores ? 'graded' : 'pending'),
    ...(scores
      ? {
          ai: {
            questions: valid.map((score, i) => ({ questionId: `q-${i + 1}`, score })),
            totalScore: valid.reduce((sum, s) => sum + s, 0),
            model: { provider: 'p', model: 'm' },
            finishedAt: '2026-12-01T00:00:00.000Z',
          },
        }
      : {}),
    ...(opts.review ? { review: opts.review } : {}),
  } as GradingPaper
}

function taskOf(papers: unknown, extra: Partial<GradingTask> = {}): GradingTask {
  return {
    id: 'grading-1',
    name: '12 月 1 日作业',
    semester: '2026-秋',
    status: 'review',
    rubric: RUBRIC,
    papers,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  } as unknown as GradingTask
}

describe('buildHomeworkStats — 已交 / 未交', () => {
  it('已交按学生去重; 交了但批改失败的也算已交,并单列失败份数', () => {
    const stats = buildHomeworkStats(
      taskOf([
        paperOf('p-1', '张三', [10, 10]),
        paperOf('p-2', '张三', null, { status: 'pending' }),
        paperOf('p-3', '李四', null, { status: 'failed' }),
      ]),
      ['张三', '李四', '王五'],
    )
    expect(stats.submitted).toEqual(['张三', '李四'])
    expect(stats.missing).toEqual(['王五'])
    expect(stats.failed).toBe(1)
    expect(stats.graded).toBe(1)
  })

  it('认不出是谁的卷不算已交,单列未归组份数', () => {
    const stats = buildHomeworkStats(
      taskOf([paperOf('p-1', null, null, { status: 'unassigned' }), paperOf('p-2', '张三', [5, 5])]),
      ['张三', '李四'],
    )
    expect(stats.submitted).toEqual(['张三'])
    expect(stats.unassigned).toBe(1)
    expect(stats.missing).toEqual(['李四'])
  })

  it('没给名单时不报未交(不能把全班都说成没交); rosterCount 为 0,调用方据此不写「全班都交了」', () => {
    const stats = buildHomeworkStats(taskOf([paperOf('p-1', '张三', [5, 5])]))
    expect(stats.submitted).toEqual(['张三'])
    expect(stats.missing).toEqual([])
    expect(stats.rosterCount).toBe(0)
    // 名单全是空白项等于没有名单
    expect(buildHomeworkStats(taskOf([]), ['', '  ']).rosterCount).toBe(0)
  })

  it('没有扫描件的卷记录不算已交', () => {
    const noFiles = paperOf('p-1', '张三', [5, 5])
    noFiles.files = []
    const stats = buildHomeworkStats(taskOf([noFiles]), ['张三'])
    expect(stats.submitted).toEqual([])
    expect(stats.missing).toEqual(['张三'])
    // 有归属但没文件: 不算未归组,也不进任何统计
    expect(stats.unassigned).toBe(0)
    expect(stats.graded).toBe(0)
  })

  it('有 AI 结果但一题分数都读不出的卷不算已批', () => {
    const empty = paperOf('p-1', '张三', [5, 5])
    empty.ai!.questions = []
    const stats = buildHomeworkStats(taskOf([empty]))
    expect(stats.graded).toBe(0)
    expect(stats.questions.map((q) => q.graded)).toEqual([0, 0])
  })

  it('名单里的空白项与重复名字不算人', () => {
    const stats = buildHomeworkStats(taskOf([paperOf('p-1', '张三', [5, 5])]), [
      ' 张三 ',
      '',
      '  ',
      '李四',
      '李四',
    ])
    expect(stats.missing).toEqual(['李四'])
    // 名单人数 = 去空白、去重后的名字个数(交了的也算名单里的人)
    expect(stats.rosterCount).toBe(2)
  })
})

describe('buildHomeworkStats — 按题情况与订正清单', () => {
  const stats = buildHomeworkStats(
    taskOf([
      paperOf('p-1', '张三', [10, 4]),
      paperOf('p-2', '李四', [0, 10]),
      paperOf('p-3', '王五', [10, 10]),
    ]),
  )

  it('每题数出已批份数、没得满分份数、0 分份数', () => {
    expect(stats.questions).toEqual([
      { questionId: 'q-1', title: '第 1 题', fullMark: 10, graded: 3, notFull: 1, zero: 1 },
      { questionId: 'q-2', title: '第 2 题', fullMark: 10, graded: 3, notFull: 1, zero: 0 },
    ])
  })

  it('订正清单只列有没得满分题的学生,并带上题号与题名', () => {
    expect(stats.corrections).toEqual([
      { studentName: '张三', questions: [{ id: 'q-2', title: '第 2 题' }] },
      { studentName: '李四', questions: [{ id: 'q-1', title: '第 1 题' }] },
    ])
  })

  it('教师改过分的题按改后的算', () => {
    const reviewed = buildHomeworkStats(
      taskOf([
        paperOf('p-1', '张三', [3, 10], {
          review: { questions: { 'q-1': { score: 10 } }, reviewedAt: '' },
        }),
      ]),
    )
    expect(reviewed.questions[0]?.notFull).toBe(0)
    expect(reviewed.corrections).toEqual([])
  })

  it('同一学生有两份卷时只算首份有结果的', () => {
    const twice = buildHomeworkStats(
      taskOf([paperOf('p-1', '张三', [10, 10]), paperOf('p-2', '张三', [0, 0])]),
    )
    expect(twice.questions[0]).toMatchObject({ graded: 1, notFull: 0, zero: 0 })
    expect(twice.corrections).toEqual([])
  })

  it('AI 结果缺了某题的分数时,这道题不把这份卷算进已批', () => {
    const partial = taskOf([paperOf('p-1', '张三', [10, 10])])
    partial.papers[0]!.ai!.questions = [{ questionId: 'q-1', score: 10 }]
    const stats = buildHomeworkStats(partial)
    expect(stats.questions.map((q) => q.graded)).toEqual([1, 0])
  })

  it('全对时订正清单为空', () => {
    const perfect = buildHomeworkStats(taskOf([paperOf('p-1', '张三', [10, 10])]))
    expect(perfect.corrections).toEqual([])
  })
})

describe('buildHomeworkStats — 容器守卫', () => {
  it('papers 不是数组时按没有卷处理', () => {
    const stats = buildHomeworkStats(taskOf({}), ['张三'])
    expect(stats.submitted).toEqual([])
    expect(stats.missing).toEqual(['张三'])
    expect(stats.questions.map((q) => q.graded)).toEqual([0, 0])
  })

  it('量规含 null 元素时跳过它,不抛', () => {
    const task = taskOf([paperOf('p-1', '张三', [10, 10])])
    task.rubric = [null, ...RUBRIC] as unknown as GradingTask['rubric']
    const stats = buildHomeworkStats(task)
    expect(stats.questions.map((q) => q.questionId)).toEqual(['q-1', 'q-2'])
  })
})
