// =============================================================
// gradingService — 日常作业模式(任务类型 / 作业要求 / AI 拟定标准 / 换标准重批 / 不发布)
//
// 背景: 批改任务原先没有类型字段,整套流程按考试卷设计(要量规、发布成绩)。
// 契约:
//   - 旧任务 JSON 没有 kind,一律按考试卷处理,不迁移数据;
//   - 日常作业: 没给批改模式时默认快改; 不发布成绩(publishTask 拒绝且不建考试);
//   - AI 拟定的评分标准写进量规并标 rubricDraftedByAi; 教师改过就摘掉这个标;
//   - 已有批改结果后任务类型不能再改; 评分标准要改只能走「换标准重批」
//     (清掉全部结果与复核,任务回到就绪)。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = await vi.hoisted(async () => {
  const { fileTmpDir } = await import('./helpers/temp-dir')
  let userData = ''
  return {
    getPath: (name: string) => {
      if (name === 'userData') return (userData ||= `${fileTmpDir()}/grading-hw-svc-test`)
      throw new Error(`Unexpected path: ${name}`)
    },
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))

import { gradingService } from '../../src/main/services/grading/grading-service'
import { academicService } from '../../src/main/services/academic-service'
import { isHomeworkTask, normalizeGradingKind } from '../../src/shared/grading-helpers'
import type { GradingTask } from '../../src/shared/types'

const tasksDir = () => path.join(mocks.getPath('userData'), 'grading', 'tasks')
const taskJson = (id: string) => path.join(tasksDir(), `${id}.json`)

/** 直接改落盘的任务 JSON(造「已经批完」的状态,不必真跑模型) */
async function patchTaskFile(id: string, mutate: (task: GradingTask) => void): Promise<void> {
  const task = JSON.parse(await fsp.readFile(taskJson(id), 'utf-8')) as GradingTask
  mutate(task)
  await fsp.writeFile(taskJson(id), JSON.stringify(task, null, 2))
}

const RUBRIC = [
  { id: 'q-1', title: '第 1 题', fullMark: 10, order: 1 },
  { id: 'q-2', title: '第 2 题', fullMark: 10, order: 2 },
]

const gradedPaper = (id: string, studentName: string) => ({
  id,
  studentName,
  files: [{ name: `${id}.jpg`, storedName: `${id}.jpg`, mime: 'image/jpeg', bytes: 10 }],
  uploadedAt: '2026-12-01T00:00:00.000Z',
  status: 'graded',
  ai: {
    questions: [
      { questionId: 'q-1', score: 8 },
      { questionId: 'q-2', score: 10 },
    ],
    totalScore: 18,
    model: { provider: 'p', model: 'm' },
    finishedAt: '2026-12-01T00:00:00.000Z',
  },
  review: { questions: { 'q-1': { score: 9 } }, reviewedAt: '2026-12-02T00:00:00.000Z' },
})

/** 造一个「已批完、在复核」的日常作业任务 */
async function gradedHomeworkTask(name: string): Promise<GradingTask> {
  const task = await gradingService.createTask({ name, semester: '2026-秋', kind: 'homework' })
  await patchTaskFile(task.id, (t) => {
    t.status = 'review'
    t.rubric = RUBRIC
    t.rubricDraftedByAi = true
    t.homeworkNotes = '上一轮的讲评建议'
    t.papers = [
      gradedPaper('paper-1', '张三'),
      gradedPaper('paper-2', '李四'),
      {
        id: 'paper-3',
        studentName: null,
        files: [{ name: 'p3.jpg', storedName: 'p3.jpg', mime: 'image/jpeg', bytes: 10 }],
        uploadedAt: '2026-12-01T00:00:00.000Z',
        status: 'unassigned',
      },
    ] as GradingTask['papers']
  })
  return gradingService.getTask(task.id)
}

describe('gradingService — 任务类型与作业要求', () => {
  beforeAll(async () => {
    await fsp.mkdir(tasksDir(), { recursive: true })
  })
  afterAll(async () => {
    await fsp.rm(mocks.getPath('userData'), { recursive: true, force: true })
  })

  it('createTask: 没给类型就是考试卷; 日常作业落盘,批改模式没给时默认快改', async () => {
    const exam = await gradingService.createTask({ name: '月考', semester: 's' })
    expect(exam.kind).toBe('exam')

    const homework = await gradingService.createTask({
      name: '作业',
      semester: 's',
      kind: 'homework',
    })
    expect(homework.kind).toBe('homework')
    expect(homework.gradingStrategy).toBe('fast')

    // 教师自己选了档位就按选的来
    const chosen = await gradingService.createTask({
      name: '作业二',
      semester: 's',
      kind: 'homework',
      gradingStrategy: 'standard',
    })
    expect(chosen.gradingStrategy).toBe('standard')

    // 考试卷不因类型改默认档位
    expect(exam.gradingStrategy).toBeUndefined()
  })

  it('createTask: 非法任务类型拒绝', async () => {
    await expect(
      gradingService.createTask({ name: 'x', semester: 's', kind: 'quiz' as never }),
    ).rejects.toThrow('非法任务类型: quiz(exam/homework)')
  })

  it('createTask / updateTask: 作业要求去首尾空白后落盘,空串当作没有', async () => {
    const task = await gradingService.createTask({
      name: '作业要求',
      semester: 's',
      kind: 'homework',
      homeworkBrief: '  课本第 42 页 1–8 题  ',
    })
    expect(task.homeworkBrief).toBe('课本第 42 页 1–8 题')

    const cleared = await gradingService.updateTask(task.id, { homeworkBrief: '   ' })
    expect(cleared.homeworkBrief).toBeUndefined()

    const edited = await gradingService.updateTask(task.id, { homeworkBrief: '只做奇数题' })
    expect(edited.homeworkBrief).toBe('只做奇数题')
  })

  it('作业要求太长或不是字符串时拒绝', async () => {
    await expect(
      gradingService.createTask({
        name: '太长',
        semester: 's',
        kind: 'homework',
        homeworkBrief: '要'.repeat(501),
      }),
    ).rejects.toThrow('作业要求')
    const task = await gradingService.createTask({ name: '类型错', semester: 's' })
    await expect(
      gradingService.updateTask(task.id, { homeworkBrief: 42 as never }),
    ).rejects.toThrow('作业要求')
  })

  it('旧任务 JSON 没有 kind: 读出来按考试卷算', async () => {
    const legacy = {
      id: 'grading-legacy-1',
      name: '老任务',
      semester: '2025-春',
      status: 'review',
      rubric: RUBRIC,
      papers: [] as GradingTask['papers'],
      createdAt: '2025-03-01T00:00:00.000Z',
      updatedAt: '2025-03-01T00:00:00.000Z',
    }
    await fsp.writeFile(taskJson(legacy.id), JSON.stringify(legacy))
    const loaded = await gradingService.getTask(legacy.id)
    expect(normalizeGradingKind(loaded.kind)).toBe('exam')
    expect(isHomeworkTask(loaded)).toBe(false)
    // 列表里的也认得出不是作业
    const listed = (await gradingService.listTasks()).find((t) => t.id === legacy.id)
    expect(listed && isHomeworkTask(listed)).toBe(false)
  })

  it('updateTask: 还没有批改结果时可以改任务类型', async () => {
    const task = await gradingService.createTask({ name: '待改', semester: 's' })
    const toHomework = await gradingService.updateTask(task.id, { kind: 'homework' })
    expect(toHomework.kind).toBe('homework')
    const back = await gradingService.updateTask(task.id, { kind: 'exam' })
    expect(back.kind).toBe('exam')
  })

  it('updateTask: 已有批改结果后不能再改任务类型(改回同类型不算改)', async () => {
    const task = await gradedHomeworkTask('类型锁定')
    await expect(gradingService.updateTask(task.id, { kind: 'exam' })).rejects.toThrow(
      '已有批改结果,任务类型不可修改',
    )
    // 同类型放行,任务不变
    const same = await gradingService.updateTask(task.id, { kind: 'homework' })
    expect(same.kind).toBe('homework')
  })

  it('updateTask: 考试卷已发布后同样不能改成日常作业', async () => {
    const task = await gradingService.createTask({ name: '已发布', semester: 's' })
    await patchTaskFile(task.id, (t) => {
      t.status = 'published'
    })
    await expect(gradingService.updateTask(task.id, { kind: 'homework' })).rejects.toThrow(
      '已有批改结果,任务类型不可修改',
    )
  })
})

describe('gradingService — AI 拟定标准与换标准重批', () => {
  it('saveAiDraftedRubric: 把 AI 拟定的题目写进量规并标上「AI 拟定」', async () => {
    const task = await gradingService.createTask({
      name: '拟定',
      semester: 's',
      kind: 'homework',
    })
    const saved = await gradingService.saveAiDraftedRubric(task.id, RUBRIC)
    expect(saved.rubric.map((q) => q.title)).toEqual(['第 1 题', '第 2 题'])
    expect(saved.rubricDraftedByAi).toBe(true)
  })

  it('saveAiDraftedRubric: 空量规、结构非法、考试卷都拒绝; 被拒后任务不变', async () => {
    const homework = await gradingService.createTask({ name: '拟定守卫', semester: 's', kind: 'homework' })
    await expect(gradingService.saveAiDraftedRubric(homework.id, [])).rejects.toThrow('没有拟定出任何题目')
    await expect(
      gradingService.saveAiDraftedRubric(homework.id, [{ id: 'q-1', title: '', fullMark: 1, order: 1 }]),
    ).rejects.toThrow('量规')
    const untouched = await gradingService.getTask(homework.id)
    expect(untouched.rubric).toEqual([])
    expect(untouched.rubricDraftedByAi).toBeUndefined()

    const exam = await gradingService.createTask({ name: '考试卷不许', semester: 's' })
    await expect(gradingService.saveAiDraftedRubric(exam.id, RUBRIC)).rejects.toThrow('只有日常作业')
  })

  it('saveAiDraftedRubric: 批改进行中也能写(拟定就发生在批改作业里,任务已在批改态)', async () => {
    const task = await gradingService.createTask({ name: '批改中拟定', semester: 's', kind: 'homework' })
    await gradingService.setStatus(task.id, 'ready')
    await gradingService.setStatus(task.id, 'grading')
    const saved = await gradingService.saveAiDraftedRubric(task.id, RUBRIC)
    expect(saved.status).toBe('grading')
    expect(saved.rubricDraftedByAi).toBe(true)
  })

  it('updateTask: 教师自己改过评分标准后,不再是「AI 拟定」', async () => {
    const task = await gradingService.createTask({ name: '改标准', semester: 's', kind: 'homework' })
    await gradingService.saveAiDraftedRubric(task.id, RUBRIC)
    const edited = await gradingService.updateTask(task.id, {
      rubric: [{ id: 'q-1', title: '第 1 题(改)', fullMark: 20, order: 1 }],
    })
    expect(edited.rubricDraftedByAi).toBeUndefined()
    expect(edited.rubric[0]?.fullMark).toBe(20)
  })

  it('replaceHomeworkRubric: 换标准后清掉全部结果与复核,任务回到就绪', async () => {
    const task = await gradedHomeworkTask('换标准')
    const replaced = await gradingService.replaceHomeworkRubric(task.id, [
      { id: 'q-1', title: '新第 1 题', fullMark: 20, order: 1 },
    ])
    expect(replaced.status).toBe('ready')
    expect(replaced.rubric.map((q) => q.title)).toEqual(['新第 1 题'])
    expect(replaced.rubricDraftedByAi).toBeUndefined()
    expect(replaced.homeworkNotes).toBeUndefined()
    expect(
      replaced.papers.map((p) => ({ name: p.studentName, status: p.status, ai: p.ai, review: p.review })),
    ).toEqual([
      { name: '张三', status: 'pending', ai: undefined, review: undefined },
      { name: '李四', status: 'pending', ai: undefined, review: undefined },
      // 认不出是谁的卷保持未归组,归属不动
      { name: null, status: 'unassigned', ai: undefined, review: undefined },
    ])
    // 落盘了,不是只改了内存
    const reloaded = await gradingService.getTask(task.id)
    expect(reloaded.status).toBe('ready')
    expect(reloaded.papers[0]?.ai).toBeUndefined()
  })

  it('replaceHomeworkRubric: 没有归属却带着失败状态的卷,换标准后仍是未归组(不会变成待批),错误一并清掉', async () => {
    const task = await gradedHomeworkTask('没归属的失败卷')
    await patchTaskFile(task.id, (t) => {
      t.papers.push({
        id: 'paper-9',
        studentName: null,
        files: [{ name: 'p9.jpg', storedName: 'p9.jpg', mime: 'image/jpeg', bytes: 10 }],
        uploadedAt: '2026-12-01T00:00:00.000Z',
        status: 'failed',
        error: '上一次的失败原因',
      } as (typeof t.papers)[number])
    })
    const replaced = await gradingService.replaceHomeworkRubric(task.id, RUBRIC)
    expect(replaced.papers.find((p) => p.id === 'paper-9')).toMatchObject({
      studentName: null,
      status: 'unassigned',
    })
    expect(replaced.papers.find((p) => p.id === 'paper-9')?.error).toBeUndefined()
  })

  it('replaceHomeworkRubric: 考试卷、批改进行中、已发布、非法量规都拒绝且不动任务', async () => {
    const exam = await gradingService.createTask({ name: '考试卷不许换', semester: 's' })
    await expect(gradingService.replaceHomeworkRubric(exam.id, RUBRIC)).rejects.toThrow('只有日常作业')

    const homework = await gradedHomeworkTask('换标准守卫')
    await expect(gradingService.replaceHomeworkRubric(homework.id, [])).rejects.toThrow('没有题目')
    await expect(
      gradingService.replaceHomeworkRubric(homework.id, [
        { id: 'q-1', title: '重复', fullMark: 1, order: 1 },
        { id: 'q-1', title: '重复', fullMark: 1, order: 2 },
      ]),
    ).rejects.toThrow('重复')
    // 被拒后原有结果与复核原样保留
    const untouched = await gradingService.getTask(homework.id)
    expect(untouched.status).toBe('review')
    expect(untouched.papers[0]?.ai?.totalScore).toBe(18)
    expect(untouched.papers[0]?.review).toBeDefined()

    await patchTaskFile(homework.id, (t) => {
      t.status = 'grading'
    })
    await expect(gradingService.replaceHomeworkRubric(homework.id, RUBRIC)).rejects.toThrow(
      'AI 批改进行中',
    )

    await patchTaskFile(homework.id, (t) => {
      t.status = 'published'
    })
    await expect(gradingService.replaceHomeworkRubric(homework.id, RUBRIC)).rejects.toThrow('已发布')
  })

  it('replaceHomeworkRubric: 还没批过的任务等于直接改量规', async () => {
    const draft = await gradingService.createTask({ name: '草稿换标准', semester: 's', kind: 'homework' })
    const replaced = await gradingService.replaceHomeworkRubric(draft.id, RUBRIC)
    expect(replaced.status).toBe('draft')
    expect(replaced.rubric).toHaveLength(2)
  })
})

describe('gradingService — 讲评建议与发布', () => {
  it('saveHomeworkNotes: 讲评建议落盘; 批改进行中也能写; 空串清掉', async () => {
    const task = await gradingService.createTask({ name: '讲评', semester: 's', kind: 'homework' })
    const saved = await gradingService.saveHomeworkNotes(task.id, '  多数同学第 2 题单位没换算  ')
    expect(saved.homeworkNotes).toBe('多数同学第 2 题单位没换算')

    await gradingService.setStatus(task.id, 'ready')
    await gradingService.setStatus(task.id, 'grading')
    const during = await gradingService.saveHomeworkNotes(task.id, '批改中写入')
    expect(during.homeworkNotes).toBe('批改中写入')

    const cleared = await gradingService.saveHomeworkNotes(task.id, '   ')
    expect(cleared.homeworkNotes).toBeUndefined()
  })

  it('saveHomeworkNotes: 考试卷拒绝', async () => {
    const exam = await gradingService.createTask({ name: '考试卷没有讲评', semester: 's' })
    await expect(gradingService.saveHomeworkNotes(exam.id, 'x')).rejects.toThrow('只有日常作业')
  })

  it('publishTask: 日常作业不发布成绩,也不建考试', async () => {
    const task = await gradedHomeworkTask('作业不发布')
    const createExam = vi.spyOn(academicService, 'createExam')
    try {
      await expect(gradingService.publishTask(task.id)).rejects.toThrow('日常作业不发布成绩')
      expect(createExam).not.toHaveBeenCalled()
      const after = await gradingService.getTask(task.id)
        expect(after.status).toBe('review')
      expect(after.publishedExamId).toBeUndefined()
    } finally {
      createExam.mockRestore()
    }
  })
})

describe('gradingService — 批完结果摘要(考试卷)', () => {
  it('saveCompletionSummary: 落盘并去首尾空白; 批改进行中也能写; 空串清掉', async () => {
    const task = await gradingService.createTask({ name: '结果摘要', semester: 's' })
    const saved = await gradingService.saveCompletionSummary(task.id, '  整体不错。  ')
    expect(saved.completionSummary).toBe('整体不错。')
    expect((await gradingService.getTask(task.id)).completionSummary).toBe('整体不错。')

    await gradingService.setStatus(task.id, 'ready')
    await gradingService.setStatus(task.id, 'grading')
    const during = await gradingService.saveCompletionSummary(task.id, '批改中写入')
    expect(during.completionSummary).toBe('批改中写入')

    const cleared = await gradingService.saveCompletionSummary(task.id, '   ')
    expect(cleared.completionSummary).toBeUndefined()
    expect((await gradingService.getTask(task.id)).completionSummary).toBeUndefined()
  })

  it('saveCompletionSummary: 日常作业拒绝(它的一段话是讲评建议); 非字符串拒绝', async () => {
    const homework = await gradingService.createTask({ name: '日常作业没有结果摘要', semester: 's', kind: 'homework' })
    await expect(gradingService.saveCompletionSummary(homework.id, 'x')).rejects.toThrow('只有考试卷')
    const exam = await gradingService.createTask({ name: '摘要类型', semester: 's' })
    await expect(
      gradingService.saveCompletionSummary(exam.id, 7 as unknown as string),
    ).rejects.toThrow('结果摘要必须是字符串')
  })
})
