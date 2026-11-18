// batch 118 — normalizeIdCard 不转全角字母 Ｘ/ｘ,合法 18 位证被拒
// 全角映射仅 ０-９,输入法全角尾码 Ｘ(U+FF38)不转 → 校验拒绝,
// 档案 enrichFromIdCard 静默跳过、性别/生日不回填。
// 测试证件号用 99 开头虚构区号(隐私门禁)。

import { describe, expect, it } from 'vitest'
import { normalizeIdCard, parseChineseIdCard } from '../../src/shared/id-card'

// 构造合法校验码的 18 位证(99 虚构区号)
const WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
const CHECK = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2']
function withChecksum(body17: string): string {
  let sum = 0
  for (let i = 0; i < 17; i++) sum += Number(body17[i]) * WEIGHTS[i]
  return body17 + CHECK[sum % 11]
}

// 找一个校验码为 X 的虚构证号
function findXCard(): string {
  for (let seq = 100; seq < 999; seq++) {
    const body = `99000020080101${String(seq).padStart(3, '0')}`
    const id = withChecksum(body)
    if (id.endsWith('X')) return id
  }
  throw new Error('no X card found')
}

const xCard = findXCard()
const fullwidthX = xCard
  .slice(0, 17)
  .replace(/\d/g, (d) => String.fromCharCode(0xff10 + Number(d))) + 'Ｘ'

describe('normalizeIdCard — 全角尾码 Ｘ', () => {
  it('全角数字+全角 Ｘ 归一为合法 18 位(缺陷形态: Ｘ 不转被拒)', () => {
    expect(normalizeIdCard(fullwidthX)).toBe(xCard)
  })

  it('parseChineseIdCard 全角 Ｘ 证照常解析', () => {
    const r = parseChineseIdCard(fullwidthX)
    expect(r).not.toBeNull()
    expect(r?.idCard).toBe(xCard)
    expect(r?.birthDate).toBe('2008-01-01')
  })

  it('全角小写 ｘ 同样归一', () => {
    const lower = fullwidthX.slice(0, 17) + 'ｘ'
    expect(normalizeIdCard(lower)).toBe(xCard)
  })

  it('半角 x 尾码行为不变(回归锚)', () => {
    expect(normalizeIdCard(xCard.slice(0, 17) + 'x')).toBe(xCard)
  })

  it('全角数字行为不变(回归锚)', () => {
    const fwDigits = xCard.replace(/\d/g, (d) => String.fromCharCode(0xff10 + Number(d)))
    expect(normalizeIdCard(fwDigits)).toBe(xCard)
  })
})