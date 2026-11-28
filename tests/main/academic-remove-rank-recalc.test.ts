// =============================================================
// batch 105 — removeGrades 不重算排名(batch86 同型漏网)
// 删记录后仅写本人文件,无 applyAutoClassRanks、无同步事件:
// 删第1名后其余学生 classRank 仍 2/3,学业页/周报名次错。
// 契约: 删除后同考试同科目其余学生排名按全集重算(1/2)。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `academic-rmrank-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const { academicService } = await import('../../src/main/services/academic-service')

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  await academicService.createExam({
    name: '排名重算',
    date: '2026-11-18',
    subjects: ['chinese'],
    semester: 's',
  } as never)
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('removeGrades — 排名重算', () => {
  it('删第1名后其余学生排名升为 1/2(缺陷形态: 仍 2/3)', async () => {
    const exams = await academicService.listExams()
    const examId = exams[0].id
    await academicService.batchSetGrades([
      { examId, studentName: '甲', subjectId: 'chinese', score: 95 },
      { examId, studentName: '乙', subjectId: 'chinese', score: 90 },
      { examId, studentName: '丙', subjectId: 'chinese', score: 85 },
    ])
    const before = await academicService.getExamGrades(examId)
    const rankOf = (name: string) =>
      before[name]?.find((g) => g.subjectId === 'chinese')?.classRank
    expect(rankOf('甲')).toBe(1)
    expect(rankOf('乙')).toBe(2)
    expect(rankOf('丙')).toBe(3)

    await academicService.removeGrades('甲', examId)
    const after = await academicService.getExamGrades(examId)
    expect(after['甲']).toBeUndefined()
    expect(after['乙']?.find((g) => g.subjectId === 'chinese')?.classRank).toBe(1)
    expect(after['丙']?.find((g) => g.subjectId === 'chinese')?.classRank).toBe(2)
  })
})
