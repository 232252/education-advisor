// batch 137 — 量规 null 元素致发布/汇总全链崩
// questionSubjectIds 取 q.title、effectiveTotalScoreForRubric 取 q.id、
// rubricFullMark reduce 取 q.fullMark,rubric 含 null 元素即 TypeError。
// getTask 只归一 papers.ai/review 不归一 rubric;batch122/131 已确认历史
// 任务量规字段损坏真实存在,null 元素是同族漏网(刚修的是 ai.questions 侧)。

import { describe, expect, it } from 'vitest'
import { buildPublishPayload, questionSubjectIds } from '../../src/main/services/grading/publish'
import { effectiveTotalScoreForRubric, rubricFullMark } from '../../src/shared/grading-helpers'
import type { GradingTask } from '../../src/shared/types'

function task(rubric: unknown[]): GradingTask {
  return {
    id: 't1',
    name: '量规守卫',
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

describe('questionSubjectIds — null 元素', () => {
  it('rubric:[null] 不抛(缺陷形态: q.title TypeError)', () => {
    expect(() => questionSubjectIds([null] as never)).not.toThrow()
  })

  it('混合 null 与合法题只索引合法题', () => {
    const ids = questionSubjectIds([null, validQ] as never)
    expect(ids.length).toBe(1)
    expect(ids[0]).toContain('题一')
  })

  it('合法量规照常(回归锚)', () => {
    const ids = questionSubjectIds([validQ] as never)
    expect(ids.length).toBe(1)
  })
})

describe('rubricFullMark / effectiveTotalScoreForRubric — null 元素', () => {
  it('rubricFullMark([null]) 不抛(缺陷形态: q.fullMark TypeError)', () => {
    expect(() => rubricFullMark([null] as never)).not.toThrow()
    expect(rubricFullMark([null, validQ] as never)).toBe(10)
  })

  it('effectiveTotalScoreForRubric 含 null 量规不抛', () => {
    const paper = { ai: { questions: [{ questionId: 'q1', score: 8 }] } } as never
    expect(() => effectiveTotalScoreForRubric(paper, [null, validQ] as never)).not.toThrow()
  })
})

describe('buildPublishPayload — null 量规元素', () => {
  it('rubric:[null] 不抛(缺陷形态: 发布全链崩)', () => {
    expect(() => buildPublishPayload(task([null]))).not.toThrow()
  })

  it('混合 null 量规照常发布合法题', () => {
    const payload = buildPublishPayload(task([null, validQ]))
    expect(payload.records.length).toBeGreaterThan(0)
  })
})