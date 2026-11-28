// =============================================================
// batch 142 — 学段前缀+入学年份标签被别名抢先误判为年级(撞唯一键)
// 缺陷: gradeToNumber 的高一/高二/高三与初一…别名先于 batch118 的
// /\d+[级届]/ 年份守卫。「高2024级5班」被 /高\s*2/ 命中判成高二(11),
// G11-5 与真实高二5班同键;「初2024级3班」判成初二(8)。
// 契约: 学段前缀+多位年份+级/届 → null 交人工;真实年级别名不受影响。
// =============================================================

import { describe, expect, it } from 'vitest'
import { gradeToNumber } from '../../src/shared/class-id'

describe('gradeToNumber — 学段前缀+入学年份不得误判年级', () => {
  it('高2024级5班 → null(原 /高\\s*2/ 命中判成高二)', () => {
    expect(gradeToNumber('高2024级5班')).toBeNull()
  })

  it('高2025届1班 → null', () => {
    expect(gradeToNumber('高2025届1班')).toBeNull()
  })

  it('初2024级3班 → null(原 /初\\s*中?\\s*[二2]/ 命中判成初二)', () => {
    expect(gradeToNumber('初2024级3班')).toBeNull()
  })

  it('高 2024 级 5 班(带空格) → null', () => {
    expect(gradeToNumber('高 2024 级 5 班')).toBeNull()
  })

  it('高中2024级5班 → null', () => {
    expect(gradeToNumber('高中2024级5班')).toBeNull()
  })

  it('真实年级别名不受影响(回归锚)', () => {
    expect(gradeToNumber('高一')).toBe('10')
    expect(gradeToNumber('高二3班')).toBe('11')
    expect(gradeToNumber('高三')).toBe('12')
    expect(gradeToNumber('初二')).toBe('8')
    expect(gradeToNumber('初一4班')).toBe('7')
    expect(gradeToNumber('五年级三班')).toBe('5')
  })

  it('无前缀年份守卫保持既有契约(回归锚)', () => {
    expect(gradeToNumber('2024级3班')).toBeNull()
    expect(gradeToNumber('2024届3班')).toBeNull()
  })
})