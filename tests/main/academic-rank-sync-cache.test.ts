// =============================================================
// batch 86 — 排名同步学生的缓存必须失效
// batchSetGrades 排名合并会改写组内其他学生的 classRank,
// 但调用方只失效本批学生 — 其他学生 grades 缓存 5s TTL 内陈旧。
// 契约: 服务层广播同步事件,缓存层订阅后失效受影响学生。
// =============================================================

import fsp from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}academic-rank-cache-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    userDataDir: tmpDir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return tmpDir
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))

import { academicCache } from '../../src/main/ipc/academic/cache'
import { academicService } from '../../src/main/services/academic-service'

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
})

afterAll(async () => {
  await fsp.rm(mocks.userDataDir, { recursive: true, force: true })
})

describe('排名同步 — 缓存失效接线', () => {
  it('单生改分后,组内其他学生的 grades 缓存被失效', async () => {
    const exam = await academicService.createExam({
      name: '排名缓存考试',
      type: 'midterm',
      date: '2026-11-13',
      semester: '2026-2027-1',
      subjects: ['math'],
    })
    await academicService.batchSetGrades([
      { examId: exam.id, studentName: '缓存甲', subjectId: 'math', score: 90 },
      { examId: exam.id, studentName: '缓存乙', subjectId: 'math', score: 80 },
      { examId: exam.id, studentName: '缓存丙', subjectId: 'math', score: 70 },
    ])
    // 预填缓存,模拟 UI 刚读过全班
    for (const name of ['缓存甲', '缓存乙', '缓存丙']) {
      academicCache.grades.set(name, await academicService.getGrades(name))
    }
    // 教师只改丙生 1 人 → 甲/乙排名变化,缓存必须失效
    await academicService.batchSetGrades([
      { examId: exam.id, studentName: '缓存丙', subjectId: 'math', score: 95 },
    ])
    expect(academicCache.grades.get('缓存甲')).toBeNull()
    expect(academicCache.grades.get('缓存乙')).toBeNull()
  })

  it('排名未变化的学生缓存不受无谓清空(同分改写)', async () => {
    const exam = await academicService.createExam({
      name: '排名不变考试',
      type: 'midterm',
      date: '2026-11-13',
      semester: '2026-2027-1',
      subjects: ['math'],
    })
    await academicService.batchSetGrades([
      { examId: exam.id, studentName: '稳甲', subjectId: 'math', score: 90 },
      { examId: exam.id, studentName: '稳乙', subjectId: 'math', score: 80 },
    ])
    academicCache.grades.set('稳甲', await academicService.getGrades('稳甲'))
    // 乙 80→85: 排名仍第 2,甲缓存无须失效
    await academicService.batchSetGrades([
      { examId: exam.id, studentName: '稳乙', subjectId: 'math', score: 85 },
    ])
    expect(academicCache.grades.get('稳甲')).not.toBeNull()
  })
})
