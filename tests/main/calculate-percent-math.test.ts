// batch 113 — calculate 百分号与 Math 函数组合
// 缺陷: ①mathFuncPattern 以 \b 结尾,`Math.abs(-50)%` 中 )% 无词边界 →
// 白名单误拒;②百分号正则把 Math.round(85.5)% 的参数改写成 (85.5/100) →
// 实算 Math.round(0.855)=1,教师期望 0.86,静默错 100 倍;③`50% + -3`
// 展开后 )+- 被连续运算符检查误拒。
// 修复: Math 名替换改 (?=\s*\() 前瞻;百分号支持闭括号后缀(整体除 100);
// opsForCheck 归一补 )+- 折叠。

import { describe, expect, it } from 'vitest'
import { calculateTool } from '../../src/main/services/utility-tools'

async function calc(expr: string): Promise<number> {
  const r = await calculateTool.execute('t', { expression: expr })
  const text = (r.content[0] as { text: string }).text
  // 返回形态 `🧮 <expr> = <result>`,取最后一个等号后的数值
  const m = text.match(/=\s*(-?\d+(?:\.\d+)?)\s*$/)
  return m ? Number(m[1]) : Number.NaN
}

async function calcThrows(expr: string): Promise<boolean> {
  try {
    await calculateTool.execute('t', { expression: expr })
    return false
  } catch {
    return true
  }
}

describe('calculateTool — 百分号 × Math 函数', () => {
  it('Math.abs(-50)% = 0.5(缺陷形态: 白名单误拒)', async () => {
    expect(await calc('Math.abs(-50)%')).toBeCloseTo(0.5, 10)
  })

  it('Math.round(85.5)% = 0.86(缺陷形态: 参数被改写 → 1)', async () => {
    expect(await calc('Math.round(85.5)%')).toBeCloseTo(0.86, 10)
  })

  it('(198+170+156)/3% = 174.66...(百分号只作用于字面量 3,与 100*85% 同口径)', async () => {
    expect(await calc('(198 + 170 + 156) / 3%')).toBeCloseTo(524 / 0.03, 6)
  })

  it('(85.5)% = 0.855(闭括号组整体百分比)', async () => {
    expect(await calc('(85.5)%')).toBeCloseTo(0.855, 10)
  })

  it('50% + -3 = -2.5(缺陷形态: 连续运算符误拒)', async () => {
    expect(await calc('50% + -3')).toBeCloseTo(-2.5, 10)
  })

  it('100 * 85% = 85(回归锚)', async () => {
    expect(await calc('100 * 85%')).toBeCloseTo(85, 10)
  })

  it('Math.max(85, 90) = 90(回归锚)', async () => {
    expect(await calc('Math.max(85, 90)')).toBeCloseTo(90, 10)
  })

  it('Math.sqrt(16)% = 0.04', async () => {
    expect(await calc('Math.sqrt(16)%')).toBeCloseTo(0.04, 10)
  })

  it('真正非法仍拒绝: 5 */ 2', async () => {
    expect(await calcThrows('5 */ 2')).toBe(true)
  })

  it('真正非法仍拒绝: eval("1+1")', async () => {
    expect(await calcThrows('eval("1+1")')).toBe(true)
  })
})