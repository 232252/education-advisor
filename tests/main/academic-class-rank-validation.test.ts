// =============================================================
// batch 46 — batchSetGrades 须校验 classRank
// 校验 score/fullMark 却漏 classRank: 单学生组保留手工排名,
// NaN/负数/字符串经 IPC(含 WebUI 网关)直达落盘,
// NaN 序列化成 null 静默变形,负数/小数污染排名统计。
// 契约: classRank 非 undefined 时必须是正整数,否则拒绝。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}academic-rank-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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

const baseDir = path.join(mocks.userDataDir, 'academics')

describe('batchSetGrades — classRank 校验', () => {
  beforeAll(async () => {
    await fsp.mkdir(mocks.userDataDir, { recursive: true })
    await academicService.createExam({
      name: '排名校验考试',
      type: 'midterm',
      date: '2026-03-10',
      semester: '2025-2026-2',
      scope: '',
      subjects: ['math'],
    })
  })
  afterAll(async () => {
    try {
      await fsp.rm(mocks.userDataDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  })

  async function examId(): Promise<string> {
    const exams = await academicService.listExams()
    return exams[0].id
  }

  it('负数排名被拒绝', async () => {
    const id = await examId()
    await expect(
      academicService.batchSetGrades([
        { studentName: '小明', subjectId: 'math', examId: id, score: 90, classRank: -1 },
      ]),
    ).rejects.toThrow('classRank')
  })

  it('NaN 排名被拒绝', async () => {
    const id = await examId()
    await expect(
      academicService.batchSetGrades([
        { studentName: '小明', subjectId: 'math', examId: id, score: 90, classRank: Number.NaN },
      ]),
    ).rejects.toThrow('classRank')
  })

  it('字符串排名被拒绝', async () => {
    const id = await examId()
    await expect(
      academicService.batchSetGrades([
        { studentName: '小明', subjectId: 'math', examId: id, score: 90, classRank: '3' as never },
      ]),
    ).rejects.toThrow('classRank')
  })

  it('小数排名被拒绝', async () => {
    const id = await examId()
    await expect(
      academicService.batchSetGrades([
        { studentName: '小明', subjectId: 'math', examId: id, score: 90, classRank: 2.5 },
      ]),
    ).rejects.toThrow('classRank')
  })

  it('合法正整数排名与 undefined 均通过', async () => {
    const id = await examId()
    const n = await academicService.batchSetGrades([
      { studentName: '小明', subjectId: 'math', examId: id, score: 90, classRank: 3 },
      { studentName: '小红', subjectId: 'math', examId: id, score: 80 },
    ])
    expect(n).toBe(2)
  })
})