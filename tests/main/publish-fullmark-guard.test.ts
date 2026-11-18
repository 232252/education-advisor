// batch 122 — publish 满分合计缺 finite 守卫,与汇总口径背离
// reduce 裸加,历史任务 fullMark=null/NaN(入口校验后补)时发布写入
// fullMark:NaN→序列化 null,学业页满分损坏且与 CSV 汇总不一致。
// summary-export 已用守卫过的 rubricFullMark,此处收口同一来源。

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

describe('buildPublishPayload — 满分 finite 守卫', () => {
  it('含 NaN 满分的历史任务总分科目满分有限(缺陷形态: NaN 落盘 null)', () => {
    const payload = buildPublishPayload(task([10, Number.NaN, 20]))
    const totalRecord = payload.records.find((r) => r.subjectId === TOTAL_SUBJECT_ID)
    expect(totalRecord).toBeDefined()
    expect(Number.isFinite(totalRecord!.fullMark)).toBe(true)
  })

  it('合法量规满分合计不变(回归锚)', () => {
    const payload = buildPublishPayload(task([10, 20, 30]))
    const totalRecord = payload.records.find((r) => r.subjectId === TOTAL_SUBJECT_ID)
    expect(totalRecord?.fullMark).toBe(60)
  })
})