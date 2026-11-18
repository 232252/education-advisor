// =============================================================
// batch 101 — maskIdCard 短值伪掩码(batch90 maskPhone 同型漏网)
// 固定前4后3: 8 位值暴露 7/8 位(仅 1 星),9-10 位同样近乎全明文。
// profile 表单可存任意字符串证件号(解析失败原样保留),打印报告/
// 导入预览泄露。契约: 短值按长度比例收敛可见位(≤2/3 被掩);
// 18 位标准口径不变;极短值(≤4)原样返回不伪掩。
// =============================================================

import { describe, expect, it } from 'vitest'
import { maskIdCard } from '../../src/shared/id-card'

function visibleRatio(masked: string, original: string): number {
  const stars = (masked.match(/\*/g) ?? []).length
  return stars / original.length
}

describe('maskIdCard — 短值比例掩码', () => {
  it('8 位值至少掩 2/3(缺陷形态: 前4后3 仅 1 星暴露 7/8)', () => {
    const raw = '20080101'
    const out = maskIdCard(raw)
    expect(visibleRatio(out, raw)).toBeGreaterThanOrEqual(2 / 3)
  })

  it('10 位值至少掩 2/3', () => {
    const raw = '2008010112'
    const out = maskIdCard(raw)
    expect(visibleRatio(out, raw)).toBeGreaterThanOrEqual(2 / 3)
  })

  it('12 位值至少掩一半', () => {
    const raw = '200801011234'
    const out = maskIdCard(raw)
    expect(visibleRatio(out, raw)).toBeGreaterThanOrEqual(0.5)
  })

  it('极短值(≤4)原样返回不伪掩(与 maskPhone 同口径)', () => {
    expect(maskIdCard('1234')).toBe('1234')
    expect(maskIdCard('12')).toBe('12')
  })

  it('18 位标准口径不变(回归锚)', () => {
    expect(maskIdCard('990000200801011232')).toBe('9900***********232')
  })

  it('15 位标准口径不变(回归锚)', () => {
    const out = maskIdCard('990000080101123')
    expect(out.startsWith('9900')).toBe(true)
    expect(out.endsWith('123')).toBe(true)
    expect((out.match(/\*/g) ?? []).length).toBe(8)
  })

  it('空值返回空串(回归锚)', () => {
    expect(maskIdCard('')).toBe('')
    expect(maskIdCard(undefined)).toBe('')
  })
})
