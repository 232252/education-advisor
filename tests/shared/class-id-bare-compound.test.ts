// batch 122 — 裸复合汉字班号被误判年级
// cnMap 全串 includes 扫描,'十二班' 命中「二」→2,
// computeAutoClassId('','十二班')→G2-12(应 null 交人工),
// 与真实低年级班级撞唯一键(batch90 同型)。

import { describe, expect, it } from 'vitest'
import { computeAutoClassId, gradeToNumber } from '../../src/shared/class-id'

describe('class-id — 裸复合班号不得当年级', () => {
  it('gradeToNumber("十二班") 返回 null(缺陷形态: 命中二→2)', () => {
    expect(gradeToNumber('十二班')).toBeNull()
  })

  it('computeAutoClassId("","十二班") 不产出 G2-12', () => {
    expect(computeAutoClassId('', '十二班')).toBeNull()
  })

  it('computeAutoClassId("","十一班") 不产出 G1-11', () => {
    expect(computeAutoClassId('', '十一班')).toBeNull()
  })

  it('单字班号同样不当年级(一致性)', () => {
    expect(computeAutoClassId('', '三班')).toBeNull()
  })

  it('带年级锚定照常(回归锚)', () => {
    expect(computeAutoClassId('四年级', '四年级十二班')).toBe('G4-12')
    expect(computeAutoClassId('高一', '高一十二班')).toBe('G10-12')
    expect(computeAutoClassId('', '五年级三班')).toBe('G5-3')
  })

  it('纯数字班号不当年级(回归锚)', () => {
    expect(gradeToNumber('3班')).toBeNull()
  })
})