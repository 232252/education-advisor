// =============================================================
// batch 98 — 「高中X年级」全称被判成小学年级
// 高中别名只拦 高一/高二/高三(含 高1/高2/高3),「高中一年级」
// 落入 batch90 汉字锚定 → '1' → G1-3 与真实一年级3班撞 class_id
// 唯一键,两班学生/成绩/名单互相串显(数据安全)。
// 契约: 高中全称/带空格变体 → 10/11/12;小学/初中既有行为不变。
// =============================================================

import { describe, expect, it } from 'vitest'
import { computeAutoClassId, gradeToNumber } from '../../src/shared/class-id'

describe('gradeToNumber — 高中全称年级', () => {
  it('高中一年级 → 10(缺陷形态 1)', () => {
    expect(gradeToNumber('高中一年级')).toBe('10')
  })

  it('高中二年级 → 11', () => {
    expect(gradeToNumber('高中二年级')).toBe('11')
  })

  it('高中三年级 → 12', () => {
    expect(gradeToNumber('高中三年级')).toBe('12')
  })

  it('带空格变体: 高 中 一 年 级 → 10', () => {
    expect(gradeToNumber('高 中 一 年 级')).toBe('10')
  })

  it('阿拉伯数字全称: 高中1年级 → 10', () => {
    expect(gradeToNumber('高中1年级')).toBe('10')
  })
})

describe('computeAutoClassId — 高中全称不与小学撞键', () => {
  it('高中一年级3班 → G10-3(缺陷形态 G1-3)', () => {
    expect(computeAutoClassId('', '高中一年级3班')).toBe('G10-3')
  })

  it('高中二年级3班 → G11-3', () => {
    expect(computeAutoClassId('', '高中二年级3班')).toBe('G11-3')
  })

  it('与真实一年级3班不再撞键(唯一性回归锚)', () => {
    const senior = computeAutoClassId('', '高中一年级3班')
    const primary = computeAutoClassId('', '一年级3班')
    expect(senior).toBe('G10-3')
    expect(primary).toBe('G1-3')
    expect(senior).not.toBe(primary)
  })
})

describe('既有行为不回归', () => {
  it('小学一年级仍是 1', () => {
    expect(gradeToNumber('一年级')).toBe('1')
  })

  it('五年级三班仍是 5(batch90 回归锚)', () => {
    expect(gradeToNumber('五年级三班')).toBe('5')
  })

  it('高一/高二/高三简写不变', () => {
    expect(gradeToNumber('高一')).toBe('10')
    expect(gradeToNumber('高二')).toBe('11')
    expect(gradeToNumber('高三')).toBe('12')
  })

  it('初中二年级仍是 8(batch90 回归锚)', () => {
    expect(gradeToNumber('初中二年级')).toBe('8')
  })
})
