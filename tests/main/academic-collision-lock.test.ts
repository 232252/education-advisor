// =============================================================
// batch 66 — 成绩文件清洗撞名:锁键不一致并发丢成绩 + 查询串显
// ①gradePath 用 safeName(非法字符→_),withGradeLock 用原始名:
//   "张/三"与"张\三"同落 张_三.json 却进两条独立队列,Promise.all
//   并发读-改-写后写覆盖先写,count=2 实存 1。
// ②getClassGrades 按名读文件不滤 studentName:查 B 返回 A 的分数。
// 契约: 清洗后同形的名字共享同一锁;查询只返回本人记录。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}academic-collision-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
  await academicService.createExam({
    name: '撞名测试考',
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

describe('batchSetGrades — 清洗撞名共享锁', () => {
  it('两名清洗后同形: 并发写入不互相覆盖(两条都在)', async () => {
    const eid = await examId()
    // "张/三"与"张\三" safeName 后同为 张_三 → 同一文件
    const count = await academicService.batchSetGrades([
      { examId: eid, studentName: '张/三', subjectId: 'math', score: 80 },
      { examId: eid, studentName: '张\\三', subjectId: 'chinese', score: 90 },
    ])
    expect(count).toBe(2)
    const file = path.join(gradesDir, '张_三.json')
    const stored = JSON.parse(await fsp.readFile(file, 'utf-8')) as Array<{
      studentName: string
      subjectId: string
    }>
    // 缺陷形态: 两条独立队列并发读改写,后写覆盖先写 → 只剩 1 条
    expect(stored.length).toBe(2)
    expect(new Set(stored.map((g) => g.studentName))).toEqual(new Set(['张/三', '张\\三']))
  })
})

describe('getClassGrades — 撞名不串显', () => {
  it('查 B 只返回 B 的记录(不含撞名 A 的分数)', async () => {
    const eid = await examId()
    await academicService.batchSetGrades([
      { examId: eid, studentName: '阿依·古丽', subjectId: 'math', score: 70 },
      { examId: eid, studentName: '阿依 古丽', subjectId: 'math', score: 99 },
    ])
    const result = await academicService.getClassGrades(['阿依 古丽'], eid)
    const recs = result['阿依 古丽'] ?? []
    // 缺陷形态: 读同一文件不滤 studentName → A 的 70 分串显给 B
    expect(recs.length).toBe(1)
    expect(recs[0].studentName).toBe('阿依 古丽')
    expect(recs[0].score).toBe(99)
  })
})