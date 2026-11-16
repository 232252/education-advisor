// =============================================================
// batch 76 — 考号歧义不得被学号回退吞掉(数据安全)
// 缺陷: unique() 对歧义(≥2候选)与未命中都返回 null。行考号 '5' 在
// 花名册考号列命中 B、C 两人(应 unmatched 留人工),?? 却继续回退学号列
// 命中 A → 静默把分数写给 A。跨列回退是文档化设计,但歧义时不得再猜。
// 契约: 考号列非空即终止(歧义→unmatched),仅空时才回退学号。
// =============================================================

import { describe, expect, it } from 'vitest'
import { matchGradeRowsToRoster, type GradeSheetRow } from '../../src/shared/grade-sheet'

function row(partial: Partial<GradeSheetRow>): GradeSheetRow {
  return { row: 1, name: '', studentNumber: '', examNumber: '', scores: {}, ...partial }
}

describe('matchGradeRowsToRoster — 考号歧义守卫', () => {
  it('考号命中两人(歧义) → unmatched,不回退学号记给第三人', () => {
    // A 学号=5;B/C 考号=5。行考号=5 无姓名 → 考号列歧义,应 unmatched
    const roster = [
      { name: '学生A', studentNumber: '5' },
      { name: '学生B', examNumber: '5' },
      { name: '学生C', examNumber: '5' },
    ]
    const { matched, unmatched } = matchGradeRowsToRoster([row({ examNumber: '5' })], roster)
    expect(matched).toHaveLength(0)
    expect(unmatched).toHaveLength(1)
    expect(unmatched[0]?.matchedName).toBeNull()
  })

  it('考号唯一命中 → 正常匹配(回归锚)', () => {
    const roster = [
      { name: '学生A', studentNumber: '5' },
      { name: '学生B', examNumber: '6' },
    ]
    const { matched } = matchGradeRowsToRoster([row({ examNumber: '6' })], roster)
    expect(matched).toHaveLength(1)
    expect(matched[0]?.matchedName).toBe('学生B')
    expect(matched[0]?.matchedBy).toBe('exam_number')
  })

  it('考号列空时回退学号命中(回归锚,跨列回退设计保留)', () => {
    // 行考号=7 在花名册考号列无命中,但学号列有 → 回退命中
    const roster = [{ name: '学生D', studentNumber: '7' }]
    const { matched } = matchGradeRowsToRoster([row({ examNumber: '7' })], roster)
    expect(matched).toHaveLength(1)
    expect(matched[0]?.matchedName).toBe('学生D')
  })

  it('考号歧义且学号也无唯一命中 → unmatched(回归锚)', () => {
    const roster = [
      { name: '学生B', examNumber: '5' },
      { name: '学生C', examNumber: '5' },
    ]
    const { matched, unmatched } = matchGradeRowsToRoster([row({ examNumber: '5' })], roster)
    expect(matched).toHaveLength(0)
    expect(unmatched).toHaveLength(1)
  })
})