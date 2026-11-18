// =============================================================
// batch 105 — 任务改名后重发布对账失效 → 幽灵成绩(数据安全)
// 对账按 note=`AI批改·${task.name}` 溯源,published 态可改名
// (updateTask 仅拦 grading):改名→review→删卷→重发布,新 note
// 匹配不到旧 note 记录,被删学生成绩永久残留污染排名。
// 契约: 首次发布锚定溯源 note,改名后重发布仍按锚定清理旧生。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}grading-rename-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    userDataDir: tmpDir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return tmpDir
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))

import { academicService } from '../../src/main/services/academic-service'
import { gradingService } from '../../src/main/services/grading/grading-service'

const RUBRIC = [{ id: 'q-1', title: '选择题', fullMark: 30, order: 1 }]

function aiResult() {
  return {
    questions: [{ questionId: 'q-1', score: 28 }],
    totalScore: 28,
    model: { provider: 'p', model: 'm' },
    finishedAt: new Date().toISOString(),
  }
}

async function makeImage(name: string): Promise<string> {
  const p = path.join(mocks.userDataDir, name)
  await fsp.writeFile(p, Buffer.alloc(512, 1))
  return p
}

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(mocks.userDataDir, { recursive: true, force: true }).catch(() => {})
})

describe('publishTask — 改名后重发布对账', () => {
  it('发布→改名→删卷补新卷→重发布: 旧生幽灵成绩清除', async () => {
    const task = await gradingService.createTask({ name: '原名任务', semester: 's', rubric: RUBRIC })
    const imported = await gradingService.importPapers(task.id, [
      { files: [{ path: await makeImage('a.jpg') }] },
    ])
    const p1 = imported.papers[0].id
    await gradingService.assignPaper(task.id, p1, '张三')
    await gradingService.saveAiResult(task.id, p1, aiResult())
    await gradingService.setStatus(task.id, 'ready')
    await gradingService.setStatus(task.id, 'grading')
    await gradingService.setStatus(task.id, 'review')
    await gradingService.publishTask(task.id)
    const examId = (await gradingService.getTask(task.id)).publishedExamId as string
    expect((await academicService.getGrades('张三')).filter((g) => g.examId === examId).length).toBe(2)

    // 改名(published 态允许) → review → 删旧卷补新卷 → 重发布
    await gradingService.updateTask(task.id, { name: '改名后任务' })
    await gradingService.setStatus(task.id, 'review')
    await gradingService.removePaper(task.id, p1)
    const imported2 = await gradingService.importPapers(task.id, [
      { files: [{ path: await makeImage('b.jpg') }] },
    ])
    const p2 = imported2.papers[0].id
    await gradingService.assignPaper(task.id, p2, '李四')
    await gradingService.saveAiResult(task.id, p2, aiResult())
    await gradingService.publishTask(task.id)

    // 缺陷形态: 新 note 匹配不到旧 note,张三成绩残留
    expect((await academicService.getGrades('张三')).filter((g) => g.examId === examId)).toEqual([])
    expect((await academicService.getGrades('李四')).filter((g) => g.examId === examId).length).toBe(2)
    await gradingService.deleteTask(task.id)
  })
})
