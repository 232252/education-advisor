// =============================================================
// batch 69 — 成绩对号 compactId 不去前导零
// grading-helpers.normalizeNumberForMatch 已确立"01≡1"契约
// (2026-09-13 实测事故),但 grade-sheet.compactId 仅去空白+小写:
// 档案学号'01'、Excel 数字单元格考号 1→'1' → unmatched,教师被迫
// 人工核对。契约: 纯数字编号去前导零等价(与卷面归组同口径)。
// =============================================================

import { describe, expect, it } from 'vitest'
import { matchGradeRowsToRoster } from '../../src/shared/grade-sheet'

describe('matchGradeRowsToRoster — 编号前导零等价', () => {
  it('学号 01 与 1 按编号匹配(姓名不同也能对上)', () => {
    const { matched, unmatched } = matchGradeRowsToRoster(
      [{ row: 2, name: '张叁', studentNumber: '1', examNumber: '', scores: { math: 90 } }],
      [{ name: '张三', studentNumber: '01' }],
    )
    // 缺陷形态: compactId('01')='01' ≠ '1' → unmatched
    expect(matched).toHaveLength(1)
    expect(matched[0]?.matchedName).toBe('张三')
    expect(unmatched).toHaveLength(0)
  })

  it('考号 007 与 7 等价', () => {
    const { matched } = matchGradeRowsToRoster(
      [{ row: 2, name: '李四', studentNumber: '', examNumber: '7', scores: { math: 80 } }],
      [{ name: '李四', examNumber: '007' }],
    )
    expect(matched).toHaveLength(1)
  })

  it('非数字编号不做前导零归一(防 ent_xxx01 误命中)', () => {
    const { matched, unmatched } = matchGradeRowsToRoster(
      [{ row: 2, name: '王五', studentNumber: 'ent_abc01', examNumber: '', scores: { math: 70 } }],
      [{ name: '赵六', studentNumber: 'ent_abc1' }],
    )
    // 非纯数字别名不应因去零误命中
    expect(matched).toHaveLength(0)
    expect(unmatched).toHaveLength(1)
  })

  it('完全相同编号照常匹配(不回归)', () => {
    const { matched } = matchGradeRowsToRoster(
      [{ row: 2, name: '钱七', studentNumber: '20240005', examNumber: '', scores: { math: 60 } }],
      [{ name: '钱七', studentNumber: '20240005' }],
    )
    expect(matched).toHaveLength(1)
  })
})