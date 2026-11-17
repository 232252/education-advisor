// =============================================================
// batch 86 — eaa_set_grade 必须按花名册校验学生
// 缺陷: 仅 sanitizeName 无花名册校验,模型幻觉/错别字姓名
// 直接落盘成绩文件,产生"不存在学生"的幽灵成绩。
// 契约:
// - 考试绑定 classId → 该生须在该班花名册,否则拒绝且不写盘。
// - 考试无 classId → 该生须在全校花名册,否则拒绝。
// - 花名册读取失败 → 拒绝写入(fail-closed,不得静默放行)。
// - 在册学生正常写入(回归锚)。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}eaa-set-grade-roster-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    userDataDir: tmpDir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return tmpDir
      throw new Error(`Unexpected path: ${name}`)
    }),
    eaaExecute: vi.fn(),
  }
})

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, isPackaged: false },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.eaaExecute },
}))

import { academicService } from '../../src/main/services/academic-service'
import { setGradeTool } from '../../src/main/services/eaa/tools/academic-write-tools'

const roster = (students: Array<{ name: string; class_id: string | null }>) => ({
  success: true,
  data: { students },
})

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
})

afterAll(async () => {
  await fsp.rm(mocks.userDataDir, { recursive: true, force: true })
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.eaaExecute.mockResolvedValue(
    roster([
      { name: '张三', class_id: 'G7-1' },
      { name: '李四', class_id: 'G7-2' },
    ]),
  )
})

afterEach(async () => {
  // 清理成绩文件,避免用例间串数据(考试各用例独立创建)
  await fsp.rm(path.join(mocks.userDataDir, 'academics', 'grades'), {
    recursive: true,
    force: true,
  })
})

describe('eaa_set_grade — 花名册守卫', () => {
  it('班级考试: 不在该班花名册的学生拒绝写入', async () => {
    const exam = await academicService.createExam({
      name: '班级守卫考试',
      type: 'quiz',
      date: '2026-11-10',
      semester: '2026-2027-1',
      classId: 'G7-1',
      subjects: ['math'],
    })
    // 李四在 G7-2,不在本考试班级 G7-1
    await expect(
      setGradeTool.execute('r1', {
        exam_id: exam.id,
        student: '李四',
        subject: 'math',
        score: 90,
      }),
    ).rejects.toThrow('花名册')
    expect(await academicService.getGrades('李四')).toEqual([])
  })

  it('班级考试: 幻觉姓名(全校不存在)拒绝写入', async () => {
    const exam = await academicService.createExam({
      name: '幻觉姓名考试',
      type: 'quiz',
      date: '2026-11-10',
      semester: '2026-2027-1',
      classId: 'G7-1',
      subjects: ['math'],
    })
    await expect(
      setGradeTool.execute('r2', {
        exam_id: exam.id,
        student: '王五不存在',
        subject: 'math',
        score: 90,
      }),
    ).rejects.toThrow('花名册')
    expect(await academicService.getGrades('王五不存在')).toEqual([])
  })

  it('无班级考试: 全校花名册不存在的学生拒绝写入', async () => {
    const exam = await academicService.createExam({
      name: '全校守卫考试',
      type: 'quiz',
      date: '2026-11-10',
      semester: '2026-2027-1',
      subjects: ['math'],
    })
    await expect(
      setGradeTool.execute('r3', {
        exam_id: exam.id,
        student: '王五不存在',
        subject: 'math',
        score: 90,
      }),
    ).rejects.toThrow('花名册')
    expect(await academicService.getGrades('王五不存在')).toEqual([])
  })

  it('花名册读取失败: fail-closed 拒绝写入', async () => {
    const exam = await academicService.createExam({
      name: '读取失败考试',
      type: 'quiz',
      date: '2026-11-10',
      semester: '2026-2027-1',
      subjects: ['math'],
    })
    mocks.eaaExecute.mockResolvedValue({ success: false, stderr: 'bridge down' })
    await expect(
      setGradeTool.execute('r4', {
        exam_id: exam.id,
        student: '张三',
        subject: 'math',
        score: 90,
      }),
    ).rejects.toThrow('花名册')
    expect(await academicService.getGrades('张三')).toEqual([])
  })

  it('在册学生正常写入(回归锚)', async () => {
    const exam = await academicService.createExam({
      name: '在册回归考试',
      type: 'quiz',
      date: '2026-11-10',
      semester: '2026-2027-1',
      classId: 'G7-1',
      subjects: ['math'],
    })
    const res = await setGradeTool.execute('r5', {
      exam_id: exam.id,
      student: '张三',
      subject: '数学',
      score: 92,
    })
    const text = res.content[0]?.type === 'text' ? res.content[0].text : ''
    expect(text).toContain('92')
    const grades = await academicService.getGrades('张三')
    expect(grades.find((g) => g.examId === exam.id)?.score).toBe(92)
  })
})
