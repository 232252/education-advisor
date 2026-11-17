// =============================================================
// batch 86 — 子集批量写分必须合并库内同考试同科目记录重算排名
// 缺陷: applyAutoClassRanks 只看本批 —
// ①单生改分(本批仅 1 人)不重算,该生与全班排名全部陈旧;
// ②子集批(2 人)按子集排 1/2,覆盖全班口径排名。
// 契约: 排名以「库内已有 + 本批覆盖」的全集为准(competition 口径),
// 受影响组内其他学生的落盘排名同步更新;缺考清排名口径不变。
// =============================================================

import fsp from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}academic-rank-merge-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
})

afterAll(async () => {
  await fsp.rm(mocks.userDataDir, { recursive: true, force: true })
})

async function seedClassExam(): Promise<string> {
  const exam = await academicService.createExam({
    name: `排名合并考试-${Math.random().toString(36).slice(2, 8)}`,
    type: 'midterm',
    date: '2026-11-11',
    semester: '2026-2027-1',
    subjects: ['math'],
  })
  await academicService.batchSetGrades([
    { examId: exam.id, studentName: '甲生', subjectId: 'math', score: 90 },
    { examId: exam.id, studentName: '乙生', subjectId: 'math', score: 80 },
    { examId: exam.id, studentName: '丙生', subjectId: 'math', score: 70 },
  ])
  return exam.id
}

async function rankOf(name: string, examId: string): Promise<number | undefined> {
  const grades = await academicService.getGrades(name)
  return grades.find((g) => g.examId === examId && g.subjectId === 'math')?.classRank
}

describe('batchSetGrades — 子集写分排名合并', () => {
  it('全班批写入后排名为 1/2/3(回归锚)', async () => {
    const eid = await seedClassExam()
    expect(await rankOf('甲生', eid)).toBe(1)
    expect(await rankOf('乙生', eid)).toBe(2)
    expect(await rankOf('丙生', eid)).toBe(3)
  })

  it('单生改分后本人及全班排名按全集重算', async () => {
    const eid = await seedClassExam()
    // 丙生 70→95: 应变第 1,甲生退第 2,乙生退第 3
    await academicService.batchSetGrades([
      { examId: eid, studentName: '丙生', subjectId: 'math', score: 95 },
    ])
    expect(await rankOf('丙生', eid)).toBe(1)
    expect(await rankOf('甲生', eid)).toBe(2)
    expect(await rankOf('乙生', eid)).toBe(3)
  })

  it('两人子集批不得按子集排 1/2 覆盖全班口径', async () => {
    const eid = await seedClassExam()
    // 乙生 80→98、丙生 70→96: 全集 98/96/90 → 乙1 丙2 甲3
    await academicService.batchSetGrades([
      { examId: eid, studentName: '乙生', subjectId: 'math', score: 98 },
      { examId: eid, studentName: '丙生', subjectId: 'math', score: 96 },
    ])
    expect(await rankOf('乙生', eid)).toBe(1)
    expect(await rankOf('丙生', eid)).toBe(2)
    expect(await rankOf('甲生', eid)).toBe(3)
  })

  it('单生改缺考: 本人清排名,其余按剩余全集重排', async () => {
    const eid = await seedClassExam()
    await academicService.batchSetGrades([
      { examId: eid, studentName: '甲生', subjectId: 'math', score: null },
    ])
    expect(await rankOf('甲生', eid)).toBeUndefined()
    expect(await rankOf('乙生', eid)).toBe(1)
    expect(await rankOf('丙生', eid)).toBe(2)
  })

  it('同分并列口径在合并重算下保持(1,2,2,4)', async () => {
    const eid = await seedClassExam()
    await academicService.batchSetGrades([
      { examId: eid, studentName: '丁生', subjectId: 'math', score: 80 },
    ])
    // 全集 90/80/80/70 → 甲1 乙2 丁2 丙4
    expect(await rankOf('甲生', eid)).toBe(1)
    expect(await rankOf('乙生', eid)).toBe(2)
    expect(await rankOf('丁生', eid)).toBe(2)
    expect(await rankOf('丙生', eid)).toBe(4)
  })

  it('首次录入唯一学生: 不自动生成排名(单人口径回归锚)', async () => {
    const exam = await academicService.createExam({
      name: '单人首录考试',
      type: 'quiz',
      date: '2026-11-12',
      semester: '2026-2027-1',
      subjects: ['math'],
    })
    await academicService.batchSetGrades([
      { examId: exam.id, studentName: '独生', subjectId: 'math', score: 88 },
    ])
    expect(await rankOf('独生', exam.id)).toBeUndefined()
  })

  it('不同考试互不影响: 改 A 考试分数不动 B 考试排名', async () => {
    const eidA = await seedClassExam()
    const eidB = await seedClassExam()
    await academicService.batchSetGrades([
      { examId: eidA, studentName: '丙生', subjectId: 'math', score: 99 },
    ])
    expect(await rankOf('甲生', eidB)).toBe(1)
    expect(await rankOf('乙生', eidB)).toBe(2)
    expect(await rankOf('丙生', eidB)).toBe(3)
  })
})
