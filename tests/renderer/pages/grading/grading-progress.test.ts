// =============================================================
// progressPercent — 批改进度百分比
// total=0 时 (index/total)*100 = NaN,模板成 'NaN%' 是非法 CSS
// 被丢弃 → 进度条 div 默认 width:auto 撑满,显示 100%(文本却 0%)。
// total<=0 必须返回 0。
// =============================================================

import { describe, expect, it } from 'vitest'
import { progressPercent } from '../../../../src/renderer/pages/Grading/lib/progress'

describe('progressPercent', () => {
  it('total=0 返回 0(不得产生 NaN)', () => {
    expect(progressPercent(0, 0)).toBe(0)
  })

  it('total 为负返回 0', () => {
    expect(progressPercent(1, -5)).toBe(0)
  })

  it('正常进度取整', () => {
    expect(progressPercent(1, 4)).toBe(25)
    expect(progressPercent(3, 4)).toBe(75)
  })

  it('index 超过 total 封顶 100', () => {
    expect(progressPercent(10, 4)).toBe(100)
  })

  it('index=0 返回 0', () => {
    expect(progressPercent(0, 10)).toBe(0)
  })

  it('非有限输入返回 0', () => {
    expect(progressPercent(Number.NaN, 10)).toBe(0)
    expect(progressPercent(1, Number.NaN)).toBe(0)
  })
})