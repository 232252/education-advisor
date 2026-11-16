// =============================================================
// batch 84 — 成绩对号: 学号指向他人须告警(数据安全)
// 缺陷: matchGradeRowsToRoster 仅校验 row.examNumber 与档案不一致,
// row.studentNumber 指向另一名学生时零告警按姓名写入。
// 触发: 粘贴错位常见「姓名=张三、学号=李四的学号」→ 分数可能记错人
// 且教师无任何提示。契约: 学号命中他人时 warnings 须含学号冲突提示
// (仍按姓名匹配不新建学生,与考号告警同口径)。
// =============================================================

import { describe, expect, it } from 'vitest'
import { matchGradeRowsToRoster } from '../../src/shared/grade-sheet'

const row = (over: Partial<{ name: string; studentNumber: string; examNumber: string }> = {}) => ({
  row: 2,
  name: '测试甲',
  studentNumber: '',
  examNumber: '',
  scores: { chinese: 90 },
  ...over,
})

describe('matchGradeRowsToRoster — 学号冲突告警', () => {
  it('姓名唯一命中但学号是另一人的 → 须告警', () => {
    const { matched } = matchGradeRowsToRoster([row({ studentNumber: 'S-002' })], [
      { name: '测试甲', studentNumber: 'S-001' },
      { name: '测试乙', studentNumber: 'S-002' },
    ])
    expect(matched).toHaveLength(1)
    expect(matched[0]?.matchedName).toBe('测试甲')
    expect(matched[0]?.matchedBy).toBe('name')
    expect(matched[0]?.warnings.some((w) => w.includes('学号'))).toBe(true)
  })

  it('学号与档案一致 → 无告警(回归锚)', () => {
    const { matched } = matchGradeRowsToRoster([row({ studentNumber: 'S-001' })], [
      { name: '测试甲', studentNumber: 'S-001' },
      { name: '测试乙', studentNumber: 'S-002' },
    ])
    expect(matched[0]?.warnings).toEqual([])
  })

  it('学号非任何人的编号 → 告警提示不一致(不新建学生)', () => {
    const { matched } = matchGradeRowsToRoster([row({ studentNumber: 'S-999' })], [
      { name: '测试甲', studentNumber: 'S-001' },
    ])
    expect(matched[0]?.matchedName).toBe('测试甲')
    expect(matched[0]?.warnings.some((w) => w.includes('学号'))).toBe(true)
  })

  it('档案无学号信息 → 不告警(无从比对)', () => {
    const { matched } = matchGradeRowsToRoster([row({ studentNumber: 'S-001' })], [
      { name: '测试甲' },
    ])
    expect(matched[0]?.warnings).toEqual([])
  })

  it('按学号匹配命中本人 → 不告警(回归锚)', () => {
    const { matched } = matchGradeRowsToRoster(
      [{ ...row({ studentNumber: 'S-002' }), name: '' }],
      [
        { name: '测试甲', studentNumber: 'S-001' },
        { name: '测试乙', studentNumber: 'S-002' },
      ],
    )
    expect(matched[0]?.matchedName).toBe('测试乙')
    expect(matched[0]?.matchedBy).toBe('student_number')
    expect(matched[0]?.warnings).toEqual([])
  })
})
