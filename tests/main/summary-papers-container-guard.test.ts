// batch 141 — buildSummaryCsv 对 task.papers 无容器守卫
// for(const paper of task.papers);getTask 仅在 Array.isArray 时归一,
// 损坏 JSON papers:{}/缺键原样放行 → 导出 IPC 整体 TypeError。
// 与 batch134/137/138 已修的 rubric/questions 容器守卫同族漏网。

import { describe, expect, it } from 'vitest'
import { buildSummaryCsv } from '../../src/main/services/grading/summary-export'
import type { GradingTask } from '../../src/shared/types'

function task(papers: unknown): GradingTask {
  return {
    id: 't1',
    name: '试卷容器守卫',
    createdAt: '2026-09-08T04:00:00.000Z',
    rubric: [{ id: 'q1', title: '题一', fullMark: 10 }],
    papers,
  } as unknown as GradingTask
}

describe('buildSummaryCsv — papers 容器守卫', () => {
  it('papers:{} 不抛(缺陷形态: for-of TypeError)', () => {
    expect(() => buildSummaryCsv(task({}))).not.toThrow()
  })

  it('papers 缺键不抛', () => {
    const t = task([])
    delete (t as { papers?: unknown }).papers
    expect(() => buildSummaryCsv(t)).not.toThrow()
  })

  it('papers:[null] 不抛(元素守卫)', () => {
    expect(() => buildSummaryCsv(task([null]))).not.toThrow()
  })

  it('合法 papers 照常(回归锚)', () => {
    const csv = buildSummaryCsv(
      task([
        {
          id: 'paper-1',
          studentName: '测试甲',
          status: 'graded',
          ai: { questions: [{ questionId: 'q1', score: 8 }] },
        },
      ]),
    )
    expect(csv).toContain('测试甲')
  })
})