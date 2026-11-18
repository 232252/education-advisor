// batch 118 — gradeToNumber 入学年份守卫漏"届"字
// /\d+\s*级/ 只挡"2024级","2024届3班"落 \d+ 兜底取 2024 → G2024-3,
// 与 batch90 撞唯一键事故同型(毕业届标签常见于高中)。

import { describe, expect, it } from 'vitest'
import { computeAutoClassId, gradeToNumber, inferClassFromLabel } from '../../src/shared/class-id'

describe('class-id — 毕业届年份守卫', () => {
  it('gradeToNumber("2024届") 返回 null(缺陷形态: 2024)', () => {
    expect(gradeToNumber('2024届')).toBeNull()
  })

  it('computeAutoClassId("","2024届3班") 不产出 G2024-3', () => {
    expect(computeAutoClassId('', '2024届3班')).toBeNull()
  })

  it('inferClassFromLabel("2024届3班") 不产出 G2024-*', () => {
    const r = inferClassFromLabel('2024届3班')
    expect(r?.class_id ?? '').not.toMatch(/^G2024/)
  })

  it('"2024级"守卫行为不变(回归锚)', () => {
    expect(gradeToNumber('2024级')).toBeNull()
    expect(computeAutoClassId('', '2024级3班')).toBeNull()
  })

  it('正常年级不受影响(回归锚)', () => {
    expect(computeAutoClassId('高一', '高一3班')).toBe('G10-3')
    expect(computeAutoClassId('', '九年级3班')).toBe('G9-3')
  })
})