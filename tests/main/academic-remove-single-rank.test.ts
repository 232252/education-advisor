// =============================================================
// batch 142 — removeGrades 删至组内仅剩 1 人时幸存者保留陈旧名次
// 缺陷: applyAutoClassRanks 单人组保留原名次(保护单生保存的手工排名),
// 删除重算复用该规则 → 甲(95,rank1)/乙(90,rank2) 删甲后,全班唯一
// 有分的乙仍显示第 2 名。契约: 删除重算在组内只剩 1 名有分学生且其
// 名次>1 时归位第 1;手工第 1 名不动;多人组重算行为不变(batch105)。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const tmpDir = `${process.env.TEMP || process.env.TMP || '/tmp'}/academic-remove-single-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    tmpDir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return tmpDir
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))

import { academicService } from '../../src/main/services/academic-service'

beforeAll(async () => {
  await fsp.mkdir(mocks.tmpDir, { recursive: true })
  await academicService.createExam({
    name: '删名次考',
    type: 'monthly',
    date: '2026-04-01',
    semester: '2025-2026-2',
  })
})
afterAll(async () => {
  await fsp.rm(mocks.tmpDir, { recursive: true, force: true }).catch(() => {})
})

async function examId(): Promise<string> {
  const exams = await academicService.listExams()
  return exams[0].id
}

describe('removeGrades — 删到只剩 1 人时名次归位', () => {
  it('两人组删第 1 名后,幸存者从第 2 名归位第 1 名', async () => {
    const eid = await examId()
    await academicService.batchSetGrades([
      { examId: eid, studentName: '甲生', subjectId: 'math', score: 95 },
      { examId: eid, studentName: '乙生', subjectId: 'math', score: 90 },
    ])
    const before = await academicService.getGrades('乙生')
    expect(before.find((g) => g.subjectId === 'math')?.classRank).toBe(2)

    await academicService.removeGrades('甲生', eid)
    const after = await academicService.getGrades('乙生')
    const rec = after.find((g) => g.subjectId === 'math')
    // 缺陷形态: 单人组保留规则使乙仍为第 2 名(全班唯一有分学生)
    expect(rec?.classRank ?? 1).toBe(1)
  })

  it('多人组删第 1 名后其余重算(回归锚,batch105)', async () => {
    const eid = await examId()
    await academicService.batchSetGrades([
      { examId: eid, studentName: '丙生', subjectId: 'chinese', score: 120 },
      { examId: eid, studentName: '丁生', subjectId: 'chinese', score: 110 },
      { examId: eid, studentName: '戊生', subjectId: 'chinese', score: 100 },
    ])
    await academicService.removeGrades('丙生', eid)
    const ding = await academicService.getGrades('丁生')
    const wu = await academicService.getGrades('戊生')
    expect(ding.find((g) => g.subjectId === 'chinese')?.classRank).toBe(1)
    expect(wu.find((g) => g.subjectId === 'chinese')?.classRank).toBe(2)
  })
})