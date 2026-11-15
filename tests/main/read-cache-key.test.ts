// =============================================================
// batch 34 — 读缓存键须按参数数组精确区分
// 原键 args.join(' '):search 引号短语 ["打架 --limit 5"](单 token)
// 与 ["打架","--limit","5"](三 token)同键不同义,10s 内后者命中前者空结果。
// 契约: 不同参数数组 → 不同缓存键。
// =============================================================

import { describe, expect, it } from 'vitest'
import { ReadCache } from '../../src/main/services/eaa/binary-discovery'

describe('ReadCache.key — 参数数组精确区分', () => {
  it('引号短语单 token 与拆分多 token 不同键', () => {
    const a = ReadCache.key('search', ['打架 --limit 5'])
    const b = ReadCache.key('search', ['打架', '--limit', '5'])
    expect(a).not.toBe(b)
  })

  it('含空格参数与拆分参数不同键', () => {
    const a = ReadCache.key('range', ['a b', 'c'])
    const b = ReadCache.key('range', ['a', 'b', 'c'])
    expect(a).not.toBe(b)
  })

  it('相同参数数组同键(不回归)', () => {
    expect(ReadCache.key('search', ['打架', '--limit', '5'])).toBe(
      ReadCache.key('search', ['打架', '--limit', '5']),
    )
  })
})