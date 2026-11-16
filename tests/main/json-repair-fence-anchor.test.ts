// =============================================================
// batch 81 — JSON 修复剥围栏不得删改字符串值内容(数据损坏)
// parseJsonObject 先全局 replace(/```(?:json)?/gi,'') 再解析,合法 JSON
// 字符串值含 ``` 时(批改评语谈代码/markdown 极常见)首候选即被静默删改
// 后按成功返回。契约: 仅锚定剥整段首尾围栏,字符串内 ``` 原样保留。
// =============================================================

import { describe, expect, it } from 'vitest'
import { parseJsonObject, parseJsonWithRepair } from '../../src/main/utils/json-repair'

describe('parseJsonObject — 围栏剥离字符串安全', () => {
  it('字符串值含 ```json 不被删改(合法 JSON 直接成功)', () => {
    const input = '{"note":"use ```json fences"}'
    const r = parseJsonObject(input) as { note: string }
    expect(r.note).toBe('use ```json fences')
  })

  it('字符串值含裸 ``` 不被删改', () => {
    const input = '{"code":"a ``` b"}'
    const r = parseJsonObject(input) as { code: string }
    expect(r.code).toBe('a ``` b')
  })

  it('整段围栏包裹仍剥掉(回归锚)', () => {
    expect(parseJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(parseJsonObject('```\n{"a":1}\n```')).toEqual({ a: 1 })
  })

  it('围栏包裹且字符串含 ``` 两者兼顾', () => {
    const input = '```json\n{"note":"x ``` y"}\n```'
    const r = parseJsonObject(input) as { note: string }
    expect(r.note).toBe('x ``` y')
  })
})

describe('parseJsonWithRepair — 围栏剥离字符串安全', () => {
  it('非法 JSON(尾逗号)走修复路径,字符串内 ``` 仍保留', () => {
    const input = '{"note":"a ``` b","x":1,}'
    const r = parseJsonWithRepair(input) as { note: string; x: number }
    expect(r.note).toBe('a ``` b')
    expect(r.x).toBe(1)
  })
})