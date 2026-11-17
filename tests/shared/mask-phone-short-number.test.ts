// =============================================================
// batch 90 — 短号/座机脱敏不得近乎全明文
// 缺陷: maskPhone 对 7–10 位号码固定「前3+****+后4」,
// 7 位号码(8765432)→ 876****5432 实际暴露全部 7 位;
// 带区号座机(010-8765432,10 位)→ 010****5432 暴露 7/10 位。
// 消费点: 打印报告家长电话(StudentReportDocument)、
// Excel 导入预览(ExcelImportDialog)——纸质件流转范围不可控,
// 脱敏形同虚设。
// 契约: 11 位手机号保持既有「前3后4」;短号按比例收敛可见位,
// 保证中段被掩;极短号不产出伪掩码。
// =============================================================

import { describe, expect, it } from 'vitest'
import { maskPhone } from '../../src/shared/id-card'

/** 统计输出里真实可见的数字位数(星号不计) */
function visibleDigits(masked: string): number {
  return masked.replace(/\D/g, '').replace(/\*/g, '').length
}

describe('maskPhone — 11 位手机号契约不变(回归锚)', () => {
  it('13812345678 → 138****5678', () => {
    expect(maskPhone('13812345678')).toBe('138****5678')
  })
})

describe('maskPhone — 短号/座机不得全明文', () => {
  it('7 位座机 8765432 不再暴露全部数字', () => {
    const m = maskPhone('8765432')
    // 缺陷形态: '876****5432' → 可见 7 位(全暴露)
    expect(visibleDigits(m)).toBeLessThan(7)
    expect(m).toContain('*')
  })

  it('带区号座机 010-8765432(10 位)可见位少于半数', () => {
    const m = maskPhone('010-8765432')
    // 缺陷形态: '010****5432' → 可见 7/10
    expect(visibleDigits(m)).toBeLessThanOrEqual(5)
    expect(m).toContain('*')
  })

  it('8 位号码可见位 < 8', () => {
    expect(visibleDigits(maskPhone('87654321'))).toBeLessThan(8)
  })

  it('9 位号码可见位 < 9', () => {
    expect(visibleDigits(maskPhone('876543210'))).toBeLessThan(9)
  })

  it('10 位号码可见位 <= 5', () => {
    expect(visibleDigits(maskPhone('0108765432'))).toBeLessThanOrEqual(5)
  })

  it('掩码后仍保留可识别的首尾(非全掩)', () => {
    const m = maskPhone('8765432')
    expect(m.startsWith('8')).toBe(true)
    expect(m.endsWith('2')).toBe(true)
  })
})

describe('maskPhone — 边界与防呆', () => {
  it('空值返回空串', () => {
    expect(maskPhone('')).toBe('')
    expect(maskPhone(undefined)).toBe('')
  })

  it('无数字输入原样返回(不产出伪掩码)', () => {
    expect(maskPhone('暂无')).toBe('暂无')
  })

  it('极短号(<=4 位)不产出误导性掩码', () => {
    // 4 位分机号无法有意义脱敏,原样返回优于伪掩码
    const m = maskPhone('1234')
    expect(m).toBe('1234')
  })

  it('含分隔符的手机号仍按 11 位口径(去格式后前3后4)', () => {
    expect(maskPhone('138-1234-5678')).toBe('138****5678')
  })
})
