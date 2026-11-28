// batch 132 — saveReview 逐题 override 缺元素级守卫
// IPC 层只校验 isRecord(review.questions) 容器;questions:{q1:null} 时
// override.comment 对 null 取属性 TypeError,教师看到裸异常而非结构化错误。

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmp = await vi.hoisted(async () => {
  const path = require('node:path') as typeof import('node:path')
  const { fileTmpDir } = await import('./helpers/temp-dir')
  return {
    dir: path.join(fileTmpDir(), `grading-review-guard-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => tmp.dir, isPackaged: false },
}))

import { gradingService } from '../../src/main/services/grading/grading-service'

describe('saveReview — 逐题元素守卫', () => {
  let taskId: string
  let paperId: string

  beforeAll(async () => {
    await fsp.mkdir(tmp.dir, { recursive: true })
    const task = await gradingService.createTask({
      name: '复核守卫',
      semester: '2026秋',
      rubric: [{ id: 'q1', title: '题一', fullMark: 10, order: 1 }],
    })
    taskId = task.id
    // 构造带 AI 结果的试卷并进入 review 状态
    const papers = [
      {
        id: 'paper-guard-1',
        studentName: '测试甲',
        files: [],
        uploadedAt: new Date().toISOString(),
        status: 'graded',
        ai: {
          questions: [{ questionId: 'q1', score: 8 }],
          totalScore: 8,
          model: { provider: 'p', model: 'm' },
          finishedAt: new Date().toISOString(),
        },
      },
    ]
    const loaded = await gradingService.getTask(taskId)
    loaded.papers = papers as never
    loaded.status = 'review'
    const taskPath = path.join(tmp.dir, 'grading', 'tasks', `${taskId}.json`)
    await fsp.mkdir(path.dirname(taskPath), { recursive: true })
    await fsp.writeFile(taskPath, JSON.stringify(loaded), 'utf8')
    paperId = 'paper-guard-1'
  })

  afterAll(async () => {
    await fsp.rm(tmp.dir, { recursive: true, force: true }).catch(() => {})
    vi.restoreAllMocks()
  })

  it('questions:{q1:null} 抛可读校验错误(缺陷形态: 裸 TypeError)', async () => {
    await expect(
      gradingService.saveReview(taskId, paperId, { questions: { q1: null } } as never),
    ).rejects.toThrow(/复核|题目|对象/)
  })

  it('questions:{q1:"str"} 同样拒绝', async () => {
    await expect(
      gradingService.saveReview(taskId, paperId, { questions: { q1: '8' } } as never),
    ).rejects.toThrow(/复核|题目|对象/)
  })

  it('合法复核照常保存(回归锚)', async () => {
    const updated = await gradingService.saveReview(taskId, paperId, {
      questions: { q1: { score: 9, comment: '良好' } },
    } as never)
    expect(updated.papers[0]?.review?.questions?.q1?.score).toBe(9)
  })
})