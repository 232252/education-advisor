// =============================================================
// deepMergeSettings 安全测试 — 原型污染防护
// settings/validation.ts 的 L-9 门禁只拦"点路径更新"入口,
// 整对象合并(渲染层 partial / settings.json 加载)走本函数,
// 危险键必须在合并层同样被丢弃,两层防线缺一不可。
// =============================================================

import { describe, expect, it } from 'vitest'
import { deepMergeSettings } from '@shared/deep-merge'

describe('deepMergeSettings — 原型污染防护', () => {
  it('顶层 __proto__ 键被丢弃,不污染 Object.prototype', () => {
    const source = JSON.parse('{"__proto__":{"polluted":"yes"},"theme":"dark"}')
    const result = deepMergeSettings({ theme: 'light' }, source)
    expect(result.theme).toBe('dark')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    // 旧实现 result['__proto__']=… 会改写 result 的原型 → 继承出污染属性
    expect((result as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(result, '__proto__')).toBe(false)
  })

  it('嵌套对象中的 __proto__ 键同样被丢弃', () => {
    const source = JSON.parse('{"general":{"__proto__":{"polluted2":"yes"},"lang":"zh"}}')
    const result = deepMergeSettings({ general: { lang: 'en' } }, source)
    expect((result.general as Record<string, unknown>).lang).toBe('zh')
    expect(({} as Record<string, unknown>).polluted2).toBeUndefined()
    // 旧实现把 result.general 的原型改写成 {polluted2} → 继承出污染属性
    expect((result.general as Record<string, unknown>).polluted2).toBeUndefined()
  })

  it('constructor 与 prototype 键被丢弃', () => {
    const source = JSON.parse('{"constructor":{"prototype":{"polluted3":"yes"}},"a":1}')
    const result = deepMergeSettings({}, source)
    expect(result.a).toBe(1)
    expect(({} as Record<string, unknown>).polluted3).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(result, 'constructor')).toBe(false)
    const result2 = deepMergeSettings({}, { prototype: { x: 1 }, b: 2 })
    expect(result2.b).toBe(2)
    expect(Object.prototype.hasOwnProperty.call(result2, 'prototype')).toBe(false)
  })

  it('正常合并语义不受影响(回归锚)', () => {
    const result = deepMergeSettings(
      { a: 1, nested: { x: 1, y: 2 } },
      { b: 2, nested: { y: 3 }, skip: undefined },
    )
    expect(result).toEqual({ a: 1, b: 2, nested: { x: 1, y: 3 } })
  })
})
