// =============================================================
// unwrapApiData — success 且 data 为 falsy(0/''/false)不得落兜底
//
// 缺陷: res.success && res.data 用真值判断,合法 0/''/false 被当缺失。
// 契约: 仅 data === undefined 才落兜底。
// =============================================================

import { describe, expect, it } from 'vitest'
import { unwrapApiData } from '../../../src/renderer/lib/academics/shared'

describe('unwrapApiData — falsy 数据', () => {
  it('success + data=0 返回 0,不落兜底', () => {
    expect(unwrapApiData({ success: true, data: 0 }, 99)).toBe(0)
  })

  it('success + data=空串 返回空串', () => {
    expect(unwrapApiData({ success: true, data: '' }, 'fallback')).toBe('')
  })

  it('success + data=false 返回 false', () => {
    expect(unwrapApiData({ success: true, data: false }, true)).toBe(false)
  })

  it('success + data=undefined 落兜底', () => {
    expect(unwrapApiData({ success: true }, 99)).toBe(99)
  })

  it('失败信封落兜底(不回归)', () => {
    expect(unwrapApiData({ success: false, data: 5 }, 99)).toBe(99)
  })

  it('success + 数组/对象正常返回(不回归)', () => {
    expect(unwrapApiData({ success: true, data: [1, 2] }, [])).toEqual([1, 2])
    expect(unwrapApiData({ success: true, data: { a: 1 } }, {})).toEqual({ a: 1 })
  })

  it('success + data=null 落兜底(null 视为缺失,不回归)', () => {
    expect(unwrapApiData({ success: true, data: null }, 'x')).toBe('x')
  })
})