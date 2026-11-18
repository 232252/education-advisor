// batch 124 — 成绩对号学号歧义仍跨列回退,分数静默记给第三人
// batch76 只修了考号列对称问题;学号列 unique 返回 null(≥2 候选)后
// 继续落考号列,考号唯一命中另一学生即按 exam_number 写入。
// 契约: 学号列非空且歧义时终止回退进 unmatched。

import { describe, expect, it } from 'vitest'
import { matchGradeRowsToRoster } from '../../src/shared/grade-sheet'

const roster = [
  { name: '张三', studentNumber: '01', examNumber: '' },
  { name: '李四', studentNumber: '01', examNumber: '' }, // 学号歧义
  { name: '王五', studentNumber: '02', examNumber: '7' },
]

describe('matchGradeRowsToRoster — 学号歧义终止回退', () => {
  it('学号歧义+考号命中第三人 → unmatched(缺陷形态: 记给王五)', () => {
    const rows = [
      { row: 2, name: '赵六', studentNumber: '01', examNumber: '7', scores: { math: 90 } },
    ]
    const r = matchGradeRowsToRoster(rows, roster)
    expect(r.matched).toHaveLength(0)
    expect(r.unmatched).toHaveLength(1)
  })

  it('学号唯一命中照常(回归锚)', () => {
    const rows = [
      { row: 2, name: '赵六', studentNumber: '02', examNumber: '', scores: { math: 90 } },
    ]
    const r = matchGradeRowsToRoster(rows, roster)
    expect(r.matched).toHaveLength(1)
    expect(r.matched[0]?.matchedName).toBe('王五')
  })

  it('考号歧义终止回退行为不变(回归锚 batch76)', () => {
    const roster2 = [
      { name: '张三', studentNumber: '01', examNumber: '7' },
      { name: '李四', studentNumber: '02', examNumber: '7' },
    ]
    const rows = [
      { row: 2, name: '赵六', studentNumber: '', examNumber: '7', scores: { math: 90 } },
    ]
    const r = matchGradeRowsToRoster(rows, roster2)
    expect(r.matched).toHaveLength(0)
  })
})