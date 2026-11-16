// =============================================================
// batch 78 — 复合汉字班号须按位值解析(十二班≠102班)
// 缺陷: normalizeClassNoChars 逐字映射 cnToNum(十→'10',二→'2'),
// "高一十二班"→"高一102班"→G10-102;"二十班"→"210"。大校 11–20 班
// 常见,建班编号错标且可能与真实 102 班撞唯一键。
// 契约: 十X=10+X、X十=X*10、X十Y=X*10+Y;单字与全角行为不变。
// =============================================================

import { describe, expect, it } from 'vitest'
import { classNoFromName, computeAutoClassId } from '../../src/shared/class-id'

describe('classNoFromName — 复合汉字班号位值', () => {
  it('十二班 → 12(非 102)', () => {
    expect(classNoFromName('高一十二班')).toBe('12')
  })

  it('二十班 → 20(非 210)', () => {
    expect(classNoFromName('二十班')).toBe('20')
  })

  it('二十三班 → 23', () => {
    expect(classNoFromName('二十三班')).toBe('23')
  })

  it('十班 → 10', () => {
    expect(classNoFromName('十班')).toBe('10')
  })

  it('括号内复合汉字:高一（十二）班 → 12', () => {
    expect(classNoFromName('高一（十二）班')).toBe('12')
  })

  it('computeAutoClassId: 高一十二班 → G10-12', () => {
    expect(computeAutoClassId('高一', '高一十二班')).toBe('G10-12')
  })

  it('单字汉字班号不变(回归锚):二班 → 2', () => {
    expect(classNoFromName('二班')).toBe('2')
  })

  it('阿拉伯数字班号不变(回归锚):4班 → 4', () => {
    expect(classNoFromName('高一4班')).toBe('4')
  })

  it('全角数字班号不变(回归锚):（２）班 → 2', () => {
    expect(classNoFromName('高一（２）班')).toBe('2')
  })
})