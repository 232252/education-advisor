// =============================================================
// batch 90 — 汉字年级须先锚定「X年级」再解析
// 缺陷: gradeToNumber 的 cnMap 按「一→九」顺序全串 includes 扫描,
// 班级名「五年级三班」先命中班号里的「三」→ G3-3(应 G5-3)。
// class_id 是班级唯一键 → 与真实「三年级3班」(G3-3)撞键,
// 建班冲突或两班学生/成绩/名单互相串显。
// 实测复现: 五年级三班→G3-3、三年级二班→G2-2、六年级一班→G1-1、
//           四年级十二班→G2-12、九年级三班→G3-3。
// 契约: 含「X年级」时以年级锚定为准;无年级字样的既有行为不变。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  classNoFromName,
  computeAutoClassId,
  gradeToNumber,
} from '../../src/shared/class-id'

describe('gradeToNumber — 汉字年级优先于班号里的汉字', () => {
  it('五年级三班 → 5(不是班号里的「三」)', () => {
    expect(gradeToNumber('五年级三班')).toBe('5')
  })

  it('三年级二班 → 3', () => {
    expect(gradeToNumber('三年级二班')).toBe('3')
  })

  it('六年级一班 → 6', () => {
    expect(gradeToNumber('六年级一班')).toBe('6')
  })

  it('九年级三班 → 9', () => {
    expect(gradeToNumber('九年级三班')).toBe('9')
  })

  it('四年级十二班 → 4(复合班号不干扰年级)', () => {
    expect(gradeToNumber('四年级十二班')).toBe('4')
  })

  it('年级与班号之间有空格: 五年级 三班 → 5', () => {
    expect(gradeToNumber('五年级 三班')).toBe('5')
  })

  it('「年」与「级」之间有空格: 五年 级三班 → 5', () => {
    expect(gradeToNumber('五年 级三班')).toBe('5')
  })
})

describe('computeAutoClassId — 汉字年级+汉字班号(小学常见写法)', () => {
  it('五年级三班 → G5-3(缺陷形态 G3-3 与三年级3班撞键)', () => {
    expect(computeAutoClassId('', '五年级三班')).toBe('G5-3')
  })

  it('三年级二班 → G3-2', () => {
    expect(computeAutoClassId('', '三年级二班')).toBe('G3-2')
  })

  it('六年级一班 → G6-1', () => {
    expect(computeAutoClassId('', '六年级一班')).toBe('G6-1')
  })

  it('四年级十二班 → G4-12', () => {
    expect(computeAutoClassId('', '四年级十二班')).toBe('G4-12')
  })

  it('九年级三班 → G9-3', () => {
    expect(computeAutoClassId('', '九年级三班')).toBe('G9-3')
  })

  it('显式传入年级参数时同样正确: (五年级三班, 五年级三班) → G5-3', () => {
    expect(computeAutoClassId('五年级三班', '五年级三班')).toBe('G5-3')
  })

  it('与真实三年级3班不再撞键(唯一性回归锚)', () => {
    const fifth = computeAutoClassId('', '五年级三班')
    const third = computeAutoClassId('', '三年级3班')
    expect(fifth).toBe('G5-3')
    expect(third).toBe('G3-3')
    expect(fifth).not.toBe(third)
  })
})

describe('gradeToNumber — 既有行为不回归', () => {
  it('纯年级(无班号)仍正确: 五年级 → 5', () => {
    expect(gradeToNumber('五年级')).toBe('5')
  })

  it('汉字年级+阿拉伯班号不变(回归锚): 五年级3班 → 5', () => {
    expect(gradeToNumber('五年级3班')).toBe('5')
  })

  it('小学四年级仍是 4(batch71 回归锚)', () => {
    expect(gradeToNumber('四年级')).toBe('4')
  })

  it('初中别名仍优先于小学表(回归锚): 初一/初二/初三 → 7/8/9', () => {
    expect(gradeToNumber('初一')).toBe('7')
    expect(gradeToNumber('初二')).toBe('8')
    expect(gradeToNumber('初三')).toBe('9')
  })

  it('五四学制初四仍是 9(batch71 回归锚)', () => {
    expect(gradeToNumber('初四')).toBe('9')
  })

  it('高中别名仍优先(回归锚): 高一/高二/高三 → 10/11/12', () => {
    expect(gradeToNumber('高一')).toBe('10')
    expect(gradeToNumber('高二')).toBe('11')
    expect(gradeToNumber('高三')).toBe('12')
  })

  it('阿拉伯数字年级不变(回归锚): 7年级 → 7', () => {
    expect(gradeToNumber('7年级')).toBe('7')
  })

  it('入学年份不当年级(回归锚): 2024级 → null', () => {
    expect(gradeToNumber('2024级')).toBeNull()
  })

  it('纯班号不当年级(回归锚): 3班 → null', () => {
    expect(gradeToNumber('3班')).toBeNull()
  })

  it('无「年级」字样时仍走 cnMap 回退(不破坏既有推断): 五 → 5', () => {
    expect(gradeToNumber('五')).toBe('5')
  })

  it('空串返回 null', () => {
    expect(gradeToNumber('')).toBeNull()
  })
})

describe('classNoFromName — 汉字班号解析不受本次修复影响', () => {
  it('五年级三班 班号取 3', () => {
    expect(classNoFromName('五年级三班')).toBe('3')
  })

  it('四年级十二班 班号取 12(batch78 位值)', () => {
    expect(classNoFromName('四年级十二班')).toBe('12')
  })

  it('五年级3班 班号取 3', () => {
    expect(classNoFromName('五年级3班')).toBe('3')
  })
})
