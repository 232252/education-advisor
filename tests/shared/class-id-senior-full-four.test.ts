// batch 128 — '高中四年级/高中4年级' 判成小学四年级撞唯一键
// batch125 守卫 /高\s*[四4]/ 拦不住"高中四";全称正则只收 [一二三123],
// '高中四年级' 落汉字锚定→4,'高中4年级' 落数字兜底→4 → G4-3 撞键。

import { describe, expect, it } from 'vitest'
import { computeAutoClassId, gradeToNumber } from '../../src/shared/class-id'

describe('class-id — 高中四年级', () => {
  it('gradeToNumber("高中四年级") 返回 null(缺陷形态: 4)', () => {
    expect(gradeToNumber('高中四年级')).toBeNull()
  })

  it('gradeToNumber("高中4年级") 返回 null', () => {
    expect(gradeToNumber('高中4年级')).toBeNull()
  })

  it('computeAutoClassId("","高中四年级3班") 不得等于 G4-3', () => {
    expect(computeAutoClassId('', '高中四年级3班')).not.toBe('G4-3')
  })

  it('computeAutoClassId("","高中4年级3班") 不得等于 G4-3', () => {
    expect(computeAutoClassId('', '高中4年级3班')).not.toBe('G4-3')
  })

  it('高中一二三照常(回归锚)', () => {
    expect(computeAutoClassId('', '高中一年级3班')).toBe('G10-3')
    expect(computeAutoClassId('', '高中2年级3班')).toBe('G11-3')
    expect(computeAutoClassId('', '高中三年级3班')).toBe('G12-3')
  })

  it('小学四年级不受影响(回归锚)', () => {
    expect(computeAutoClassId('', '四年级3班')).toBe('G4-3')
  })
})