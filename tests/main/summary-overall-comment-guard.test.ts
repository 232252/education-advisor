// batch 134 — summary-export overallComment 非字符串 .trim() 崩
// 历史损坏 JSON overallComment:42 绕过 saveReview 校验(只拦新写入),
// getTask 不归一该字段 → 导出 CSV 整体失败。batch133 asText 只修了
// paperMarkScoreRows,此处漏网。

import { describe, expect, it } from 'vitest'
import { buildSummaryCsv } from '../../src/main/services/grading/summary-export'
import type { GradingTask } from '../../src/shared/types'

function task(overallComment: unknown): GradingTask {
  return {
    id: 't1',
    name: '总评守卫',
    createdAt: '2026-09-08T04:00:00.000Z',
    rubric: [{ id: 'q1', title: '题一', fullMark: 10 }],
    papers: [
      {
        id: 'paper-1',
        studentName: '测试甲',
        status: 'graded',
        ai: { questions: [{ questionId: 'q1', score: 8 }] },
        review: { overallComment },
      },
    ],
  } as unknown as GradingTask
}

describe('buildSummaryCsv — 总评非字符串防呆', () => {
  it('overallComment:123 不抛且批语列为空(缺陷形态: .trim TypeError)', () => {
    expect(() => buildSummaryCsv(task(123))).not.toThrow()
    const csv = buildSummaryCsv(task(123))
    expect(csv).toContain('测试甲')
  })

  it('overallComment:{} 同样不抛', () => {
    expect(() => buildSummaryCsv(task({ text: 'x' }))).not.toThrow()
  })

  it('合法字符串总评照常(回归锚)', () => {
    const csv = buildSummaryCsv(task('书写工整'))
    expect(csv).toContain('书写工整')
  })

  it('缺省总评照常(回归锚)', () => {
    const csv = buildSummaryCsv(task(undefined))
    expect(csv).toContain('测试甲')
  })
})