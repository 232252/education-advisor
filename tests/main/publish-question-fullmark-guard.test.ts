// batch 131 — publish 逐题满分漏 finite 守卫(batch122 只修了总分侧)
// 历史任务 fullMark=NaN/null 时总分科目满分有限,但逐题记录仍写 NaN→
// JSON 序列化 null;渲染端 meanPct 按 fullMark>0 过滤,该科静默退出均分。

import { describe, expect, it } from 'vitest'
import { buildPublishPayload } from '../../src/main/services/grading/publish'
import { TOTAL_SUBJECT_ID } from '../../src/shared/academic-totals'
import type { GradingTask } from '../../src/shared/types'

function task(fullMarks: number[]): GradingTask {
  return {
    id: 't1',
    name: '历史任务',
    createdAt: '2026-09-08T04:00:00.000Z',
    rubric: fullMarks.map((fm, i) => ({ id: `q${i}`, title: `题${i}`, fullMark: fm })),
    papers: [
      {
        id: 'p1',
        studentName: '张三',
        status: 'review',
        ai: { questions: fullMarks.map((_, i) => ({ questionId: `q${i}`, score: 5 })) },
      },
    ],
  } as unknown as GradingTask
}

describe('buildPublishPayload — 逐题满分 finite 守卫', () => {
  it('含 NaN 满分的历史任务逐题记录满分有限(缺陷形态: NaN 落盘 null)', () => {
    const payload = buildPublishPayload(task([10, Number.NaN, 20]))
    const questionRecords = payload.records.filter((r) => r.subjectId !== TOTAL_SUBJECT_ID)
    expect(questionRecords.length).toBe(3)
    for (const r of questionRecords) {
      expect(Number.isFinite(r.fullMark)).toBe(true)
    }
  })

  it('合法量规逐题满分不变(回归锚)', () => {
    const payload = buildPublishPayload(task([10, 20, 30]))
    const questionRecords = payload.records.filter((r) => r.subjectId !== TOTAL_SUBJECT_ID)
    expect(questionRecords.map((r) => r.fullMark)).toEqual([10, 20, 30])
  })
})