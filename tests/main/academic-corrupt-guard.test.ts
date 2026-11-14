// =============================================================
// Academic Service — 损坏文件不得被读-改-写静默清空
// listExams/getGrades 把 JSON 解析失败 catch→[],createExam/
// batchSetGrades 基于该空结果整体覆写 → 既有考试/其他科成绩全丢。
// 期望: 文件存在但损坏时抛错中止写,而非按空数据覆写。
// =============================================================

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const dir = `${tmpBase}${sep}eaa-corrupt-guard-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    userDataDir: dir,
    getPath: vi.fn((n: string) => (n === 'userData' ? dir : '')),
  }
})
vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))

import { academicService } from '../../src/main/services/academic-service'

const tmpDir = mocks.userDataDir
const baseDir = () => path.join(tmpDir, 'academics')

beforeAll(async () => {
  await fsp.mkdir(baseDir(), { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true })
})

describe('损坏文件防覆写', () => {
  it('exams.json 损坏时 createExam 必须抛错,不得清空既有内容', async () => {
    const examsPath = path.join(baseDir(), 'exams.json')
    fs.writeFileSync(examsPath, '{broken json', 'utf-8')
    await expect(
      academicService.createExam({
        name: '新考试',
        type: 'quiz',
        date: '2026-05-01',
        semester: '2025-2026-2',
        subjects: [],
      }),
    ).rejects.toThrow()
    // 原损坏内容仍在(未被空数组+新考试覆写)
    expect(fs.readFileSync(examsPath, 'utf-8')).toBe('{broken json')
  })

  it('学生成绩文件损坏时 batchSetGrades 必须抛错,不得丢其他科', async () => {
    // 先建一场合法考试
    fs.writeFileSync(path.join(baseDir(), 'exams.json'), '[]', 'utf-8')
    const exam = await academicService.createExam({
      name: '合法考试',
      type: 'quiz',
      date: '2026-05-02',
      semester: '2025-2026-2',
      subjects: [],
    })
    // 该生成绩文件损坏(含其他科真实数据)
    const gradesDir = path.join(baseDir(), 'grades')
    await fsp.mkdir(gradesDir, { recursive: true })
    const gradeFile = path.join(gradesDir, '损坏丙.json')
    fs.writeFileSync(gradeFile, '{broken grades', 'utf-8')
    await expect(
      academicService.batchSetGrades([
        { examId: exam.id, studentName: '损坏丙', subjectId: 'math', score: 90 },
      ]),
    ).rejects.toThrow()
    expect(fs.readFileSync(gradeFile, 'utf-8')).toBe('{broken grades')
  })
})