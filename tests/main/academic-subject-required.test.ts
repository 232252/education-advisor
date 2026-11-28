// =============================================================
// batch 100 — batchSetGrades 服务层唯独不查 subjectId
// subjects=[] 的考试跳过成员校验,直调方(批改发布/工具)传 undefined
// subjectId → 落盘记录丢科目字段,统计/筛选/打印静默错乱。
// 契约: subjectId 必须是非空字符串(与 examId/studentName 同口径)。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `academic-subject-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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
  // 空 subjects 考试: 成员校验被跳过,subjectId 缺失记录得以直达落盘
  await academicService.createExam({
    name: '空科目考试',
    date: '2026-11-18',
    subjects: [],
    semester: 's',
  } as never)
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('batchSetGrades — subjectId 必填', () => {
  it.each([
    ['undefined', undefined],
    ['空串', ''],
    ['number', 123],
  ])('subjectId 为 %s 时拒绝', async (_label, bad) => {
    const exams = await academicService.listExams()
    const exam = exams[0]
    await expect(
      academicService.batchSetGrades([
        {
          examId: exam.id,
          studentName: '张三',
          subjectId: bad as never,
          score: 90,
        },
      ]),
    ).rejects.toThrow(/subjectId|科目/)
  })

  it('合法 subjectId 照常(回归锚)', async () => {
    const exams = await academicService.listExams()
    const exam = exams[0]
    await expect(
      academicService.batchSetGrades([
        { examId: exam.id, studentName: '张三', subjectId: 'chinese', score: 90 },
      ]),
    ).resolves.toBeTruthy()
  })
})
