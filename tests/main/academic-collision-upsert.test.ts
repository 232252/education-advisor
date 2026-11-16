// =============================================================
// batch 81 — 清洗撞名学生同科成绩互覆 / 删一人连带删另一人(数据安全)
// safeName 把「阿依·古丽」「阿依 古丽」同洗为 阿依_古丽 落同一文件。
// batchSetGrades upsert findIndex 仅按 examId+subjectId(不含 studentName)
// → 同科写入覆盖他人分数;removeGrades filter 仅按 examId → 删一人考试
// 连带删另一人。契约: 匹配/过滤须含 studentName,撞名两条并存、删除只删本人。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}academic-collision-upsert-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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

const gradesDir = path.join(mocks.userDataDir, 'academics', 'grades')
const A = '阿依·古丽'
const B = '阿依 古丽'

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
  await academicService.createExam({
    name: '撞名写入考',
    type: 'monthly',
    date: '2026-04-01',
    semester: '2025-2026-2',
  })
})
afterAll(async () => {
  await fsp.rm(mocks.userDataDir, { recursive: true, force: true }).catch(() => {})
})

async function examId(): Promise<string> {
  const exams = await academicService.listExams()
  return exams[0].id
}

async function stored(): Promise<Array<{ studentName: string; subjectId: string; score: number }>> {
  const file = path.join(gradesDir, '阿依_古丽.json')
  return JSON.parse(await fsp.readFile(file, 'utf-8'))
}

describe('batchSetGrades — 撞名同科不互覆', () => {
  it('两名同形学生同考试同科目: 两条并存不覆盖', async () => {
    const eid = await examId()
    const count = await academicService.batchSetGrades([
      { examId: eid, studentName: A, subjectId: 'math', score: 70 },
      { examId: eid, studentName: B, subjectId: 'math', score: 99 },
    ])
    expect(count).toBe(2)
    const recs = await stored()
    // 缺陷形态: findIndex 仅 examId+subjectId,B 覆盖 A → 只剩 1 条
    expect(recs.length).toBe(2)
    const byName = new Map(recs.map((g) => [g.studentName, g.score]))
    expect(byName.get(A)).toBe(70)
    expect(byName.get(B)).toBe(99)
  })
})

describe('removeGrades — 撞名删除只删本人', () => {
  it('删 A 的考试成绩: B 的同考试记录保留', async () => {
    const eid = await examId()
    await academicService.batchSetGrades([
      { examId: eid, studentName: A, subjectId: 'math', score: 70 },
      { examId: eid, studentName: B, subjectId: 'math', score: 99 },
    ])
    const removed = await academicService.removeGrades(A, eid)
    expect(removed).toBe(1)
    const recs = await stored()
    // 缺陷形态: filter 仅 examId,A/B 同考试都被删 → 文件清空
    expect(recs.length).toBe(1)
    expect(recs[0].studentName).toBe(B)
    expect(recs[0].score).toBe(99)
  })
})