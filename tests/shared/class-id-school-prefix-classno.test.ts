// batch 134 — 「高中十二班/初中十二班」→ G2-12 撞唯一键
// 不中 seniorFull(中后是十非一二三)、不中初中别名、不中纯班号守卫
// (有前缀),落 cnMap 命中「二」→2;classNoFromName 取 12 → G2-12
// 与真实二年级12班撞键(batch78 确认大校 11-20 班真实存在)。

import { describe, expect, it } from 'vitest'
import { computeAutoClassId, gradeToNumber } from '../../src/shared/class-id'

describe('class-id — 学段前缀+纯班号', () => {
  it('高中十二班 不得产出 G2-12(缺陷形态: cnMap 命中二)', () => {
    expect(computeAutoClassId('', '高中十二班')).not.toBe('G2-12')
  })

  it('初中十二班 不得产出 G2-12', () => {
    expect(computeAutoClassId('', '初中十二班')).not.toBe('G2-12')
  })

  it('高中三班 不得产出 G3-3', () => {
    expect(computeAutoClassId('', '高中三班')).not.toBe('G3-3')
  })

  it('gradeToNumber("高中十二班") 返回 null 交人工', () => {
    expect(gradeToNumber('高中十二班')).toBeNull()
  })

  it('带年级的学段标签照常(回归锚)', () => {
    expect(computeAutoClassId('', '高中一年级3班')).toBe('G10-3')
    expect(computeAutoClassId('', '初中二年级3班')).toBe('G8-3')
    expect(computeAutoClassId('高一', '高一十二班')).toBe('G10-12')
  })

  it('真实低年级照常(回归锚)', () => {
    expect(computeAutoClassId('', '二年级12班')).toBe('G2-12')
  })
})