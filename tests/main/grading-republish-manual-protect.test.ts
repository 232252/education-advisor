// =============================================================
// batch 84 — 重发布对账不得误删教师手工成绩(数据安全)
// 缺陷: publishTask 对账判定用 grades.some(note===taskNote),删除却调
// removeGrades(studentName, examId) 清掉该生该考试**全部**记录。
// 触发: 学生被改派/删卷后,教师在同考试给其手工录入了其他科目分
// (无 taskNote) → 重发布时手工分被连带删除,与注释承诺矛盾。
// 契约: 只删本任务溯源(note)的记录,教师手工录入必须保留。
// 真实文件集成: gradingService + academicService 同临时目录。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}grading-repub-manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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

describe('publishTask — 重发布对账保护教师手工成绩', () => {
  it('改派后重发布: 旧生 AI 记录清除,同考试手工录入保留', async () => {
    const { task, paperId } = await setupReviewTask(
      '改派保护手工',
      '张三',
      await makeImage('m1.jpg'),
    )
    await gradingService.publishTask(task.id)
    const examId = (await gradingService.getTask(task.id)).publishedExamId as string

    // 教师手工修正张三的选择题分(同考试已有科目,upsert 后无 taskNote)
    await academicService.batchSetGrades([
      { studentName: '张三', examId, subjectId: '1.选择题', score: 30, fullMark: 30 },
    ])

    // 改派李四后重发布
    await gradingService.setStatus(task.id, 'review')
    await gradingService.assignPaper(task.id, paperId, '李四')
    await gradingService.publishTask(task.id)

    const remain = (await academicService.getGrades('张三')).filter((g) => g.examId === examId)
    // AI 溯源记录必须清除
    expect(remain.some((g) => g.note === `AI批改·改派保护手工`)).toBe(false)
    // 教师手工修正的选择题分必须保留(upsert 后 note 已被抹掉)
    const manual = remain.find((g) => g.subjectId === '1.选择题')
    expect(manual?.score).toBe(30)
    await gradingService.deleteTask(task.id)
  })

  it('removeGrades 带 note 过滤: 只删溯源记录(服务层契约)', async () => {
    const { task } = await setupReviewTask('note过滤删除', '王五', await makeImage('m2.jpg'))
    await gradingService.publishTask(task.id)
    const examId = (await gradingService.getTask(task.id)).publishedExamId as string
    // 教师手工修正解答题分(无 taskNote)
    await academicService.batchSetGrades([
      { studentName: '王五', examId, subjectId: '2.解答题', score: 18, fullMark: 20 },
    ])

    const removed = await academicService.removeGrades('王五', examId, {
      note: 'AI批改·note过滤删除',
    })
    expect(removed).toBe(2) // 仅 AI 溯源 2 条(选择题/总分),手工解答题保留
    const remain = (await academicService.getGrades('王五')).filter((g) => g.examId === examId)
    expect(remain.length).toBe(1)
    expect(remain[0]?.subjectId).toBe('2.解答题')
    expect(remain[0]?.score).toBe(18)
    await gradingService.deleteTask(task.id)
  })
})
