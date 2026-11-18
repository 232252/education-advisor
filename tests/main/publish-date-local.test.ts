// batch 118 — 发布日期用 UTC 截断,东八区凌晨考试日期错一天
// createdAt 是 toISOString(),本地 00:00–08:00 建任务且未填 examDate 时
// slice(0,10) 取到昨天。shared/academic-time 明文契约"日期一律本地时区"。

import { describe, expect, it } from 'vitest'
import { buildPublishPayload } from '../../src/main/services/grading/publish'
import type { GradingTask } from '../../src/shared/types'

function task(createdAt: string, examDate?: string): GradingTask {
  return {
    id: 't1',
    name: '凌晨任务',
    createdAt,
    examDate,
    rubric: [{ id: 'q1', title: '选择题', fullMark: 10 }],
    papers: [
      {
        id: 'p1',
        studentName: '张三',
        status: 'review',
        ai: { questions: [{ id: 'q1', score: 8 }] },
      },
    ],
  } as unknown as GradingTask
}

describe('buildPublishPayload — 日期本地口径', () => {
  it('UTC 17:00(东八区次日 01:00)取本地日期(缺陷形态: 取昨天)', () => {
    // 2026-09-08T17:00Z = 东八区 2026-09-09 01:00
    const payload = buildPublishPayload(task('2026-09-08T17:00:00.000Z'))
    const expected = new Date('2026-09-08T17:00:00.000Z')
    const pad = (x: number) => String(x).padStart(2, '0')
    const localDate = `${expected.getFullYear()}-${pad(expected.getMonth() + 1)}-${pad(expected.getDate())}`
    expect(payload.examInput.date).toBe(localDate)
  })

  it('显式 examDate 优先(回归锚)', () => {
    const payload = buildPublishPayload(task('2026-09-08T17:00:00.000Z', '2026-09-10'))
    expect(payload.examInput.date).toBe('2026-09-10')
  })

  it('白天创建日期不变(回归锚)', () => {
    const payload = buildPublishPayload(task('2026-09-08T04:00:00.000Z'))
    expect(payload.examInput.date).toBe('2026-09-08')
  })
})