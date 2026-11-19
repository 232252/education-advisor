// batch 131 — calculate 千分位逗号被当 JS 逗号运算符,静默错值
// 白名单放行 ,(为 Math.min 参数),new Function 求值 '1,234'→(1,234)=234;
// 全角 '1，234' 经替换同样命中。教师输入千分位总分答案静默错一个量级。

import { describe, expect, it } from 'vitest'
import { calculateTool } from '../../src/main/services/utility-tools'

async function calc(expr: string): Promise<number> {
  const r = await calculateTool.execute('t', { expression: expr })
  const text = (r.content[0] as { text: string }).text
  const m = text.match(/=\s*(-?\d+(?:\.\d+)?)\s*$/)
  return m ? Number(m[1]) : Number.NaN
}

describe('calculateTool — 千分位', () => {
  it('1,234 = 1234(缺陷形态: 逗号运算符得 234)', async () => {
    expect(await calc('1,234')).toBe(1234)
  })

  it('全角 1，234 同样归一', async () => {
    expect(await calc('1，234')).toBe(1234)
  })

  it('1,234 + 1 = 1235', async () => {
    expect(await calc('1,234 + 1')).toBe(1235)
  })

  it('Math.min(1,2) 参数逗号不受影响(回归锚)', async () => {
    expect(await calc('Math.min(1,2)')).toBe(1)
  })

  it('Math.max(10,20,30) 多参数照常(回归锚)', async () => {
    expect(await calc('Math.max(10,20,30)')).toBe(30)
  })

  it('普通加法照常(回归锚)', async () => {
    expect(await calc('198 + 170 + 156')).toBe(524)
  })
})