// batch 133 — publish/汇总 studentName 门径只判 null 漏 undefined
// 损坏卷缺 studentName 键(JSON 序列化丢 undefined)时 undefined!==null
// 放行:汇总出无名行计入均分,publish 产物经 grade-handlers typeof 校验
// 整批抛错发布全失败且错误文案难定位。

import { describe, expect, it } from 'vitest'
import { buildPublishPayload } from '../../src/main/services/grading/publish'
import { buildSummaryCsv } from '../../src/main/services/grading/summary-export'
import type { GradingTask } from '../../src/shared/types'

function task(papers: unknown[]): GradingTask {
  return {
    id: 't1',
    name: '姓名门径',
    createdAt: '2026-09-08T04:00:00.000Z',
    rubric: [{ id: 'q1', title: '题一', fullMark: 10 }],
    papers,
  } as unknown as GradingTask
}

const gradedPaper = {
  id: 'paper-1',
  // studentName 键缺失(undefined)
  status: 'graded',
  ai: { questions: [{ questionId: 'q1', score: 8 }] },
}

const namedPaper = {
  id: 'paper-2',
  studentName: '测试甲',
  status: 'graded',
  ai: { questions: [{ questionId: 'q1', score: 9 }] },
}

describe('buildPublishPayload — undefined 姓名门径', () => {
  it('缺 studentName 键的卷进 skipped 不落成绩(缺陷形态: undefined 放行)', () => {
    const payload = buildPublishPayload(task([gradedPaper, namedPaper]))
    const names = payload.records.map((r) => r.studentName)
    expect(names.every((n) => typeof n === 'string' && n.length > 0)).toBe(true)
    expect(payload.skipped.length).toBeGreaterThanOrEqual(1)
  })

  it('显式 null 姓名照常 skipped(回归锚)', () => {
    const payload = buildPublishPayload(task([{ ...gradedPaper, studentName: null }, namedPaper]))
    expect(payload.skipped.length).toBeGreaterThanOrEqual(1)
  })
})

describe('buildSummaryCsv — undefined 姓名门径', () => {
  it('缺 studentName 键的卷不出无名行(缺陷形态: 计入均分)', () => {
    const csv = buildSummaryCsv(task([gradedPaper, namedPaper]))
    expect(csv).toContain('测试甲')
    // 不得出现空姓名行(,, 开头或行首逗号)
    const lines = csv.split('\n').filter((l) => l.trim().length > 0)
    const dataLines = lines.slice(1)
    for (const line of dataLines) {
      expect(line.startsWith(',')).toBe(false)
    }
  })
})