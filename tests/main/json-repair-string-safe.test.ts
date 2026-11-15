// =============================================================
// batch 35 — 尾逗号修复不得改字符串内部内容
// 原 /,\s*([}\]])/g 全局替换不识别字符串边界,字符串值含 ," } 等
// 序列被静默删改后按成功返回,数据损坏。契约: 仅去结构尾逗号,
// 字符串值原样保留。
// =============================================================

import { describe, expect, it } from 'vitest'
import { parseJsonObject } from '../../src/main/utils/json-repair'

describe('parseJsonObject — 尾逗号修复字符串安全', () => {
  it('字符串值内的逗号+括号不被删改(非法 JSON 走修复路径)', () => {
    // 对象末尾尾逗号 → 首次 JSON.parse 失败 → 进尾逗号修复;
    // 字符串值 "a,]b" 内的 ,] 不得被正则误删
    const input = '{"note":"a,]b","x":1,}'
    const r = parseJsonObject(input) as { note: string; x: number }
    expect(r.note).toBe('a,]b')
    expect(r.x).toBe(1)
  })

  it('正常尾逗号仍修复(不回归)', () => {
    const r = parseJsonObject('{"a":1,"b":[1,2,],}') as { a: number; b: number[] }
    expect(r.a).toBe(1)
    expect(r.b).toEqual([1, 2])
  })
})