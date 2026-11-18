// batch 126 — eaa_grading_overview/student 总分用旧口径,与发布/汇总背离
// effectiveTotalScore 只遍历 AI 自身题目;AI 缺 q2 但教师已覆盖 q2 时
// 概览均分/单生总分忽略覆盖分(部分和),publish/summary 均用 ForRubric。
// 教师问 AI"班级均分"得到与已发布成绩不一致的数。

import os from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ listTasks: vi.fn() }))

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: { listTasks: mocks.listTasks },
}))

import { gradingOverviewTool, gradingStudentTool } from '../../src/main/services/eaa/tools/grading-tools'

function task() {
  return {
    id: 't1',
    name: '期中',
    status: 'graded',
    semester: '2026秋',
    examDate: '2026-05-01',
    createdAt: '2026-05-01T00:00:00Z',
    rubric: [
      { id: 'q1', title: '选择题', fullMark: 10 },
      { id: 'q2', title: '解答题', fullMark: 20 },
    ],
    papers: [
      {
        id: 'p1',
        studentName: '张三',
        status: 'graded',
        ai: { questions: [{ questionId: 'q1', score: 10 }] }, // AI 缺 q2
        review: { questions: { q2: { score: 5 } } }, // 教师覆盖 q2
      },
    ],
  }
}

function payloadOf(r: unknown): Record<string, unknown> {
  const text = (r as { content: Array<{ text: string }> }).content[0].text
  const m = text.match(/\{[\s\S]*\}/)
  return m ? (JSON.parse(m[0]) as Record<string, unknown>) : {}
}

describe('eaa_grading_overview — 量规口径均分', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listTasks.mockResolvedValue([task()])
  })

  it('AI 缺题但教师覆盖 → 均分含覆盖分(缺陷形态: 部分和 10)', async () => {
    const r = await gradingOverviewTool.execute('t', {})
    const data = payloadOf(r) as { tasks: Array<{ avg_score: number; full_mark: number }> }
    expect(data.tasks[0]?.avg_score).toBe(15)
    expect(data.tasks[0]?.full_mark).toBe(30)
  })

  it('量规缺题且无覆盖 → 均分 null 不计部分和(防呆)', async () => {
    const t = task()
    t.papers[0]!.review = { questions: {} }
    mocks.listTasks.mockResolvedValue([t])
    const r = await gradingOverviewTool.execute('t', {})
    const data = payloadOf(r) as { tasks: Array<{ avg_score: number | null }> }
    expect(data.tasks[0]?.avg_score).toBeNull()
  })
})

describe('eaa_grading_student — 量规口径总分', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listTasks.mockResolvedValue([task()])
  })

  it('单生总分含教师覆盖分(缺陷形态: 10)', async () => {
    const r = await gradingStudentTool.execute('t', { name: '张三' })
    const data = payloadOf(r) as { papers: Array<{ total: number }> }
    expect(data.papers[0]?.total).toBe(15)
  })
})