// batch 133 — gradeToNumber 汉字年级锚定可被子串抢先命中
// /([一二三四五六七八九])\s*年\s*级/ 未锚定多位:'十二年级3班' 命中内部
// 「二年级」→2 → G2-3 与真实二年级3班撞唯一键(batch90/98/122/128 撞键族)。

import { describe, expect, it } from 'vitest'
import { computeAutoClassId, gradeToNumber } from '../../src/shared/class-id'

describe('class-id — 复合汉字年级', () => {
  it('十二年级 → 12(缺陷形态: 子串命中二年级→2)', () => {
    expect(gradeToNumber('十二年级')).toBe('12')
  })

  it('十一年级 → 11', () => {
    expect(gradeToNumber('十一年级')).toBe('11')
  })

  it('十年级 → 10', () => {
    expect(gradeToNumber('十年级')).toBe('10')
  })

  it('computeAutoClassId("","十二年级3班") 不得等于 G2-3', () => {
    expect(computeAutoClassId('', '十二年级3班')).not.toBe('G2-3')
    expect(computeAutoClassId('', '十二年级3班')).toBe('G12-3')
  })

  it('单字年级照常(回归锚)', () => {
    expect(gradeToNumber('二年级')).toBe('2')
    expect(computeAutoClassId('', '五年级三班')).toBe('G5-3')
    expect(computeAutoClassId('', '九年级3班')).toBe('G9-3')
  })

  it('高中别名不受影响(回归锚)', () => {
    expect(computeAutoClassId('高一', '高一3班')).toBe('G10-3')
    expect(computeAutoClassId('高三', '高三3班')).toBe('G12-3')
  })
})