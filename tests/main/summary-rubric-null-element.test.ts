// batch 138 — buildSummaryCsv 量规 null 元素崩溃(batch137 同型漏网)
// grading-helpers 已加元素守卫,但 builder 自身 rubric.map 取 q.title/q.id
// 无守卫;getTask 只归一 papers.ai/review 不归一 rubric。
// 损坏 JSON rubric:[null,{...}] → 导出 IPC 整体 TypeError。

import { describe, expect, it } from 'vitest'
import { buildSummaryCsv } from '../../src/main/services/grading/summary-export'
import type { GradingTask } from '../../src/shared/types'

function task(rubric: unknown[]): GradingTask {
  return {
    id: 't1',
    name: '汇总量规守卫',
    createdAt: '2026-09-08T04:00:00.000Z',
    rubric,
    papers: [
      {
        id: 'paper-1',
        studentName: '测试甲',
        status: 'graded',
        ai: { questions: [{ questionId: 'q1', score: 8 }] },
      },
    ],
  } as unknown as GradingTask
}

const validQ = { id: 'q1', title: '题一', fullMark: 10 }

describe('buildSummaryCsv — 量规 null 元素', () => {
  it('rubric:[null] 不抛(缺陷形态: q.title TypeError)', () => {
    expect(() => buildSummaryCsv(task([null]))).not.toThrow()
  })

  it('混合 null 量规照常导出且列数对齐', () => {
    const csv = buildSummaryCsv(task([null, validQ]))
    expect(csv).toContain('测试甲')
    expect(csv).toContain('题一')
    // 表头列数 = 序号+姓名+1题+总分+缺题数+批语 = 6
    const header = csv.split('\n')[0]
    expect(header.split(',').length).toBe(6)
  })

  it('合法量规照常(回归锚)', () => {
    const csv = buildSummaryCsv(task([validQ]))
    expect(csv).toContain('测试甲')
    expect(csv).toContain('题一')
  })
})