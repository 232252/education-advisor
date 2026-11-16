// =============================================================
// batch 71 — class-id 括号班号/全角班号/初四
// ①classNoFromName('高一(2)班'):(\d+)\s*班 被 ) 阻断 → fallback
//   首个 \d+ 命中年级 1 → G10-1(应 G10-2);带入学年份更糟 G10-2024。
// ②全角/汉字班号 高一（２）班/高一（二）班:\d 不匹配 → null → 兜底 1班。
// ③gradeToNumber('初四'):初[一二三]全不中 → cnMap 四→4 撞小学 G4
//   (五四学制初四=九年级,应 9)。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  classNoFromName,
  computeAutoClassId,
  gradeToNumber,
} from '../../src/shared/class-id'

describe('classNoFromName — 括号/全角/汉字班号', () => {
  it('半角括号 高一(2)班 取班号 2', () => {
    expect(classNoFromName('高一(2)班')).toBe('2')
  })

  it('带入学年份 2024级高一(2)班 取班号 2 而非 2024', () => {
    expect(classNoFromName('2024级高一(2)班')).toBe('2')
  })

  it('全角括号+全角数字 高一（２）班 取班号 2', () => {
    expect(classNoFromName('高一（２）班')).toBe('2')
  })

  it('汉字班号 高一（二）班 取班号 2', () => {
    expect(classNoFromName('高一（二）班')).toBe('2')
  })

  it('computeAutoClassId 高一(2)班 → G10-2', () => {
    expect(computeAutoClassId('高一', '高一(2)班')).toBe('G10-2')
  })

  it('无括号形不回归: 高一4班 → 4', () => {
    expect(classNoFromName('高一4班')).toBe('4')
    expect(classNoFromName('2024级3班')).toBe('3')
  })
})

describe('gradeToNumber — 五四学制初四', () => {
  it('初四 → 9(九年级,不撞小学四年级)', () => {
    // 缺陷形态: cnMap 四→4 → G4 撞小学
    expect(gradeToNumber('初四')).toBe('9')
  })

  it('初中四/初 4 同样 → 9', () => {
    expect(gradeToNumber('初中四')).toBe('9')
    expect(gradeToNumber('初4')).toBe('9')
  })

  it('初一/初二/初三不回归', () => {
    expect(gradeToNumber('初一')).toBe('7')
    expect(gradeToNumber('初二')).toBe('8')
    expect(gradeToNumber('初三')).toBe('9')
  })

  it('小学四年级仍是 4(不回归)', () => {
    expect(gradeToNumber('四年级')).toBe('4')
  })
})