// batch 130 — sanitizeClassId 放行 '..' 与 '--' 前缀
// 字符集 /^[A-Za-z0-9.-]+$/ 允许纯点与 -- 开头;sanitizeName/FreeText
// 均拒 --(参数注入防线),classId 独漏。classId 经 class-tools 等进 CLI 参数。

import { describe, expect, it } from 'vitest'
import { sanitizeClassId } from '../../src/main/utils/sanitize'

describe('sanitizeClassId — 危险形态', () => {
  it("'..' 拒绝(缺陷形态: 纯点放行路径语义)", () => {
    expect(() => sanitizeClassId('..')).toThrow()
  })

  it("'.' 拒绝(纯点)", () => {
    expect(() => sanitizeClassId('.')).toThrow()
  })

  it('含 .. 序列拒绝(G7..3)', () => {
    expect(() => sanitizeClassId('G7..3')).toThrow()
  })

  it("'--force' 拒绝(缺陷形态: CLI 误认 flag)", () => {
    expect(() => sanitizeClassId('--force')).toThrow()
  })

  it('合法班级编号照常(回归锚)', () => {
    expect(sanitizeClassId('G7-3')).toBe('G7-3')
    expect(sanitizeClassId('Class.A')).toBe('Class.A')
    expect(sanitizeClassId('  G7-3  ')).toBe('G7-3')
  })

  it('单连字符内部照常(回归锚)', () => {
    expect(sanitizeClassId('G-7-3')).toBe('G-7-3')
  })
})