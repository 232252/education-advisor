// =============================================================
// batch 142 — eaa_exam_grades(student)/eaa_student_grades 撞名串显
// getGrades 整文件读取,清洗撞名(阿依·古丽/阿依 古丽)同落一文件,
// 工具只按 examId/subjectId 过滤 → 他人分数混入该生明细/时间线,
// 进退步分析被污染。契约: 单生查询按 studentName 过滤(batch66 口径)。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const tmpDir = `${process.env.TEMP || process.env.TMP || '/tmp'}/eaa-tools-name-filter-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    tmpDir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return tmpDir
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))

import {
  examGradesTool,
  studentGradesTool,
} from '../../src/main/services/eaa/tools/academic-tools'

const baseDir = path.join(mocks.tmpDir, 'academics')
const gradesDir = path.join(baseDir, 'grades')
const A = '阿依·古丽'
const B = '阿依 古丽'

const EXAM = {
  id: 'exam-1',
  name: '月考',
  type: 'monthly',
  date: '2026-04-01',
  semester: '2025-2026-2',
  scope: '全班',
  subjects: ['math'],
  createdAt: '2026-04-02T00:00:00.000Z',
}

// biome-ignore lint/suspicious/noExplicitAny: 测试辅助,工具结果为泛型
async function run(tool: any, params: unknown): Promise<any> {
  const result = await tool.execute('test-call', params, undefined)
  return JSON.parse(result.content[0].text)
}

beforeAll(async () => {
  await fsp.mkdir(gradesDir, { recursive: true })
  await fsp.writeFile(path.join(baseDir, 'exams.json'), JSON.stringify([EXAM]), 'utf-8')
  // 撞名两人同洗落 阿依_古丽.json(batch81 契约: 两条并存)
  await fsp.writeFile(
    path.join(gradesDir, '阿依_古丽.json'),
    JSON.stringify([
      { examId: 'exam-1', subjectId: 'math', studentName: A, score: 70, fullMark: 150 },
      { examId: 'exam-1', subjectId: 'math', studentName: B, score: 99, fullMark: 150 },
    ]),
    'utf-8',
  )
})

afterAll(async () => {
  await fsp.rm(mocks.tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('eaa_exam_grades(student) — 撞名只返回本人', () => {
  it('查询 A 的成绩不含 B 的分数', async () => {
    const data = await run(examGradesTool, { exam_id: 'exam-1', student: A })
    expect(data.grades).toHaveLength(1)
    expect(data.grades[0].score).toBe(70)
  })
})

describe('eaa_student_grades — 撞名时间线不混入他人', () => {
  it('查询 B 的时间线只含 B 的记录', async () => {
    const data = await run(studentGradesTool, { name: B })
    expect(data.grades).toHaveLength(1)
    expect(data.grades[0].score).toBe(99)
  })
})