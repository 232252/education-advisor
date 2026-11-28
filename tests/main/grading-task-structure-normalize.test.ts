// batch 132 — getTask 无结构归一,review.questions 缺失即崩
// 历史/损坏任务 review:{}(无 questions)时 effectiveQuestionScore 的
// paper.review?.questions[id] TypeError,发布/汇总/打印全链崩。
// listTasks 只守卫 papers 数组,getTask 直接 JSON.parse 返回。

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmp = await vi.hoisted(async () => {
  const path = require('node:path') as typeof import('node:path')
  const { fileTmpDir } = await import('./helpers/temp-dir')
  return {
    dir: path.join(fileTmpDir(), `grading-task-norm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => tmp.dir, isPackaged: false },
}))

import { gradingService } from '../../src/main/services/grading/grading-service'
import { effectiveTotalScoreForRubric } from '../../src/shared/grading-helpers'

describe('getTask — 损坏结构归一', () => {
  const taskId = 'grading-corrupt-1'

  beforeAll(async () => {
    const taskDir = path.join(tmp.dir, 'grading', 'tasks')
    await fsp.mkdir(taskDir, { recursive: true })
    // review:{} 缺 questions;ai.questions 缺失
    const corrupt = {
      id: taskId,
      name: '损坏任务',
      semester: '2026秋',
      status: 'review',
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-01T00:00:00Z',
      rubric: [{ id: 'q1', title: '题一', fullMark: 10, order: 1 }],
      papers: [
        {
          id: 'paper-corrupt-1',
          studentName: '测试甲',
          files: [],
          uploadedAt: '2026-09-01T00:00:00Z',
          status: 'graded',
          ai: { totalScore: 8 },
          review: {},
        },
      ],
    }
    await fsp.writeFile(path.join(taskDir, `${taskId}.json`), JSON.stringify(corrupt), 'utf8')
  })

  afterAll(async () => {
    await fsp.rm(tmp.dir, { recursive: true, force: true }).catch(() => {})
    vi.restoreAllMocks()
  })

  it('review:{} 归一后生效分不抛(缺陷形态: TypeError 全链崩)', async () => {
    const task = await gradingService.getTask(taskId)
    const paper = task.papers[0]!
    expect(() => effectiveTotalScoreForRubric(paper, task.rubric)).not.toThrow()
    expect(effectiveTotalScoreForRubric(paper, task.rubric)).toBeNull()
  })

  it('ai.questions 缺失归一为空数组', async () => {
    const task = await gradingService.getTask(taskId)
    expect(Array.isArray(task.papers[0]?.ai?.questions)).toBe(true)
  })

  it('review.questions 归一为空对象', async () => {
    const task = await gradingService.getTask(taskId)
    expect(task.papers[0]?.review?.questions).toEqual({})
  })
})