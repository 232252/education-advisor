// =============================================================
// batch 74 — 重发布须对账清理幽灵成绩(数据安全)
// 缺陷: publishTask 重发布按 (examId,subjectId) upsert,从不删除旧记录。
// 试卷误归张三→发布→改派李四(或删卷)→重发布,张三在该考试下的成绩
// 永久残留,污染学业页/排名/周报。契约: 重发布后考试只含本次载荷学生
// 的本任务成绩(note 溯源),不再发布的学生成绩须清除。
// 真实文件集成: gradingService + academicService 同临时目录。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}grading-repub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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

async function makeImage(name: string): Promise<string> {
  const p = path.join(mocks.userDataDir, name)
  await fsp.writeFile(p, Buffer.alloc(1024, 1))
  return p
}

const RUBRIC = [
  { id: 'q-1', title: '选择题', fullMark: 30, order: 1 },
  { id: 'q-2', title: '解答题', fullMark: 20, order: 2 },
]

function aiResult() {
  return {
    questions: [
      { questionId: 'q-1', score: 28 },
      { questionId: 'q-2', score: 15 },
    ],
    totalScore: 43,
    model: { provider: 'p', model: 'm' },
    finishedAt: new Date().toISOString(),
  }
}

/** 建任务+导入一份卷+归组+批阅+进入复核态 */
async function setupReviewTask(name: string, student: string, img: string) {
  const task = await gradingService.createTask({ name, semester: 's', rubric: RUBRIC })
  const imported = await gradingService.importPapers(task.id, [{ files: [{ path: img }] }])
  const paperId = imported.papers[0]?.id as string
  await gradingService.assignPaper(task.id, paperId, student)
  await gradingService.saveAiResult(task.id, paperId, aiResult())
  await gradingService.setStatus(task.id, 'ready')
  await gradingService.setStatus(task.id, 'grading')
  await gradingService.setStatus(task.id, 'review')
  return { task, paperId }
}

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
})
afterAll(async () => {
  try {
    await fsp.rm(mocks.userDataDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
})

describe('publishTask — 重发布对账清理幽灵成绩', () => {
  it('改派后重发布: 旧生成绩清除,新生成绩写入', async () => {
    const { task, paperId } = await setupReviewTask('改派重发布', '张三', await makeImage('a.jpg'))
    await gradingService.publishTask(task.id)
    const examId = (await gradingService.getTask(task.id)).publishedExamId as string
    // 张三已有成绩
    expect((await academicService.getGrades('张三')).filter((g) => g.examId === examId).length).toBe(3)

    // 改派李四(published→review 重改流程)后重发布
    await gradingService.setStatus(task.id, 'review')
    await gradingService.assignPaper(task.id, paperId, '李四')
    await gradingService.publishTask(task.id)

    // 张三的幽灵成绩必须被清除
    expect((await academicService.getGrades('张三')).filter((g) => g.examId === examId)).toEqual([])
    // 李四成绩写入
    expect((await academicService.getGrades('李四')).filter((g) => g.examId === examId).length).toBe(3)
    await gradingService.deleteTask(task.id)
  })

  it('删卷后重发布: 被删学生成绩清除', async () => {
    const { task, paperId } = await setupReviewTask('删卷重发布', '王五', await makeImage('b.jpg'))
    await gradingService.publishTask(task.id)
    const examId = (await gradingService.getTask(task.id)).publishedExamId as string
    expect((await academicService.getGrades('王五')).filter((g) => g.examId === examId).length).toBe(3)

    // 删卷后需仍有可发布记录: 补一份赵六的卷
    await gradingService.setStatus(task.id, 'review')
    await gradingService.removePaper(task.id, paperId)
    const imported = await gradingService.importPapers(task.id, [
      { files: [{ path: await makeImage('c.jpg') }] },
    ])
    const p2 = imported.papers[0]?.id as string
    await gradingService.assignPaper(task.id, p2, '赵六')
    await gradingService.saveAiResult(task.id, p2, aiResult())
    await gradingService.publishTask(task.id)

    expect((await academicService.getGrades('王五')).filter((g) => g.examId === examId)).toEqual([])
    expect((await academicService.getGrades('赵六')).filter((g) => g.examId === examId).length).toBe(3)
    await gradingService.deleteTask(task.id)
  })

  it('同卷重发布(学生不变): 成绩覆盖更新,不误删(回归锚)', async () => {
    const { task } = await setupReviewTask('原地重发布', '钱七', await makeImage('d.jpg'))
    await gradingService.publishTask(task.id)
    const examId = (await gradingService.getTask(task.id)).publishedExamId as string
    await gradingService.publishTask(task.id)
    const grades = (await academicService.getGrades('钱七')).filter((g) => g.examId === examId)
    expect(grades.length).toBe(3)
    await gradingService.deleteTask(task.id)
  })
})