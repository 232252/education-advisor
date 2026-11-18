// batch 125 — gradeToNumber('高四')→4 撞小学四年级唯一键
// cnMap 兜底命中"四";高四(复读班)常见标签,产出 G4-3 与真实四年级 3 班
// 撞键(batch90/98 同型)。初四已特判、高中全称已修,高四漏网。
// 契约: 高四返回 null 交人工,不产出与小学冲突的键。

import { describe, expect, it } from 'vitest'
import { computeAutoClassId, gradeToNumber } from '../../src/shared/class-id'

describe('class-id — 高四复读班', () => {
  it('gradeToNumber("高四") 返回 null(缺陷形态: 命中四→4)', () => {
    expect(gradeToNumber('高四')).toBeNull()
  })

  it('computeAutoClassId("","高四3班") 不得等于四年级3班的键', () => {
    const seniorFour = computeAutoClassId('', '高四3班')
    const gradeFour = computeAutoClassId('', '四年级3班')
    expect(gradeFour).toBe('G4-3')
    expect(seniorFour).not.toBe(gradeFour)
  })

  it('高一/高二/高三照常(回归锚)', () => {
    expect(computeAutoClassId('高一', '高一3班')).toBe('G10-3')
    expect(computeAutoClassId('高二', '高二3班')).toBe('G11-3')
    expect(computeAutoClassId('高三', '高三3班')).toBe('G12-3')
  })

  it('初四=九年级行为不变(回归锚 batch71)', () => {
    expect(gradeToNumber('初四')).toBe('9')
  })
})