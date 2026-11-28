// =============================================================
// batch 103 — saveReview 评语类型未校验
// 仅校验 questions 的 score/marks,overallComment:42 或
// questions.q1.comment:{} 照存 → summary-export .trim() 崩 CSV 导出、
// grading-helpers 打印崩、ReviewWorkbench 崩复核台。
// 契约: 非字符串评语拒收;合法字符串照常。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `grading-review-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const { gradingService } = await import('../../src/main/services/grading/grading-service')

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

async function makeReviewableTask() {
  const task = await gradingService.createTask({
    name: '复核评语',
    semester: 's',
    rubric: [{ id: 'q1', title: '计算', type: 'subjective', fullMark: 10, order: 1 }],
  })
  // 直接构造带 AI 结果的试卷并置 review 态(走服务公开接口)
  const p = path.join(tmpDir, 'src.jpg')
  await fsp.writeFile(p, Buffer.alloc(64, 1))
  const withPaper = await gradingService.importPapers(task.id, [{ files: [{ path: p, name: 'a.jpg' }] }])
  const paper = withPaper.papers[0]
  await gradingService.assignPaper(task.id, paper.id, '张三')
  await gradingService.saveAiResult(task.id, paper.id, {
    questions: [{ questionId: 'q1', score: 8 }],
    totalScore: 8,
    model: { provider: 'p', model: 'm' },
    finishedAt: new Date().toISOString(),
  } as never)
  await gradingService.setStatus(task.id, 'ready')
  await gradingService.setStatus(task.id, 'grading')
  await gradingService.setStatus(task.id, 'review')
  return { taskId: task.id, paperId: paper.id }
}

describe('saveReview — 评语类型守卫', () => {
  it('overallComment 为 number 拒收(缺陷形态: 照存后导出/打印崩)', async () => {
    const { taskId, paperId } = await makeReviewableTask()
    await expect(
      gradingService.saveReview(taskId, paperId, {
        questions: {},
        overallComment: 42 as never,
      }),
    ).rejects.toThrow(/评语|comment/i)
  })

  it('逐题 comment 为对象拒收', async () => {
    const { taskId, paperId } = await makeReviewableTask()
    await expect(
      gradingService.saveReview(taskId, paperId, {
        questions: { q1: { comment: {} as never } },
      }),
    ).rejects.toThrow(/评语|comment/i)
  })

  it('合法字符串评语照常(回归锚)', async () => {
    const { taskId, paperId } = await makeReviewableTask()
    const updated = await gradingService.saveReview(taskId, paperId, {
      questions: { q1: { score: 9, comment: '步骤完整' } },
      overallComment: '整体不错',
    })
    const paper = updated.papers.find((p) => p.id === paperId)
    expect(paper?.review?.overallComment).toBe('整体不错')
  })
})
