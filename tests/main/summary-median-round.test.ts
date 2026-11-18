// batch 120 — 汇总中位数奇数分支不保留两位小数
// 偶数分支 round2,奇数直接返回 midVal;平均/最高/最低均 fmtScore,
// 分数含小数时单人/奇数人任务中位数输出长尾小数。

import { describe, expect, it } from 'vitest'
import { medianOf } from '../../src/main/services/grading/summary-export'

describe('medianOf — 两位小数口径', () => {
  it('奇数个含小数分数保留两位(缺陷形态: 长尾小数)', () => {
    expect(medianOf([28.335, 43.335, 90])).toBe(43.34)
  })

  it('单个分数同样保留两位', () => {
    expect(medianOf([43.335])).toBe(43.34)
  })

  it('偶数分支行为不变(回归锚)', () => {
    expect(medianOf([10, 20])).toBe(15)
    expect(medianOf([28.335, 43.335])).toBe(35.84)
  })

  it('整数中位数不变(回归锚)', () => {
    expect(medianOf([10, 20, 30])).toBe(20)
  })

  it('空数组返回 null(回归锚)', () => {
    expect(medianOf([])).toBeNull()
  })
})