// batch 119 — compactId 与编号归一口径漂移(点号后缀)
// compactId 只去 \s,grading-helpers normalizeNumberForMatch 去 [\s.]。
// Excel 格式化单元格/CSV 产出考号 '7.0':compactId 保留点号、非纯数字
// 不去零 → 对档案 '7' unmatched,分数被拒录。

import { describe, expect, it } from 'vitest'
import { matchGradeRowsToRoster } from '../../src/shared/grade-sheet'

const roster = [{ name: '张三', studentNumber: '01', examNumber: '7' }]

// 姓名与档案不同(张叁≠张三)强制走编号匹配路径 — 同名会先命中姓名掩盖缺陷
function row(examNumber: string) {
  return { row: 2, name: '张叁', studentNumber: '', examNumber, scores: { math: 90 } }
}

describe('matchGradeRowsToRoster — 考号点号后缀', () => {
  it("'7.0' 对档案 '7' 应命中(缺陷形态: unmatched 拒录)", () => {
    const r = matchGradeRowsToRoster([row('7.0')], roster)
    expect(r.matched).toHaveLength(1)
    expect(r.unmatched).toHaveLength(0)
  })

  it("'07.0' 前导零+点号同样命中", () => {
    const r = matchGradeRowsToRoster([row('07.0')], roster)
    expect(r.matched).toHaveLength(1)
  })

  it('纯数字前导零行为不变(回归锚)', () => {
    const r = matchGradeRowsToRoster([row('007')], roster)
    expect(r.matched).toHaveLength(1)
  })

  it('不同考号不误命中(回归锚)', () => {
    const r = matchGradeRowsToRoster(
      [{ row: 3, name: '李四', studentNumber: '', examNumber: '8.0', scores: {} }],
      roster,
    )
    expect(r.matched).toHaveLength(0)
  })
})