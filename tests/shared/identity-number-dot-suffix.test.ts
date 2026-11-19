// batch 128 — normalizeNumberForMatch 全局去点,'7.0'→'70' 误命中他人
// Excel 数字单元格考号 7 格式化为 '7.0',归一成 '70' 唯一命中考号 70 的
// 学生 → 试卷归属建议指向他人。grade-sheet compactId 已修同型(batch119:
// 仅剥 .0 尾缀),本函数漏网。

import { describe, expect, it } from 'vitest'
import { matchIdentityToStudents } from '../../src/shared/grading-helpers'

const students = [
  { name: '测试甲', aliases: ['7'] },
  { name: '测试乙', aliases: ['70'] },
]

describe('matchIdentityToStudents — 考号点号尾缀', () => {
  it("'7.0' 应命中考号 7 而非 70(缺陷形态: 全局去点拼成 70)", () => {
    const r = matchIdentityToStudents({ name: '', number: '7.0' }, students)
    expect(r.suggested).toBe('测试甲')
  })

  it("'07.0' 前导零+点号同样命中 7", () => {
    const r = matchIdentityToStudents({ name: '', number: '07.0' }, students)
    expect(r.suggested).toBe('测试甲')
  })

  it("'70' 照常命中 70(回归锚)", () => {
    const r = matchIdentityToStudents({ name: '', number: '70' }, students)
    expect(r.suggested).toBe('测试乙')
  })

  it('纯数字前导零等价不变(回归锚)', () => {
    const r = matchIdentityToStudents({ name: '', number: '007' }, students)
    expect(r.suggested).toBe('测试甲')
  })

  it('小数非整数形态不猜测(防呆)', () => {
    const r = matchIdentityToStudents({ name: '', number: '7.5' }, students)
    expect(r.suggested).toBeNull()
  })
})