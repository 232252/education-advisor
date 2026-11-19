// batch 132 — TtlLruCache 空串键逐出失效→容量无界
// if(oldestKey) 对 '' 为 falsy:缓存含空串键后每次超容逐出被跳过,
// maxEntries 失效内存无界增长。

import { describe, expect, it } from 'vitest'
import { TtlLruCache } from '../../src/main/services/eaa-cache'

describe('TtlLruCache — 空串键逐出', () => {
  it('空串键在场时超容仍逐出(缺陷形态: 容量无界)', () => {
    const cache = new TtlLruCache<number>({ ttlMs: 60000, maxEntries: 1 })
    cache.set('', 0)
    cache.set('x', 1)
    cache.set('y', 2)
    expect(cache.size()).toBeLessThanOrEqual(1)
  })

  it('空串键本身可被逐出', () => {
    const cache = new TtlLruCache<number>({ ttlMs: 60000, maxEntries: 2 })
    cache.set('', 0)
    cache.set('x', 1)
    cache.set('y', 2)
    expect(cache.size()).toBe(2)
    expect(cache.get('')).toBeNull()
  })

  it('非空键逐出行为不变(回归锚)', () => {
    const cache = new TtlLruCache<number>({ ttlMs: 60000, maxEntries: 2 })
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('c', 3)
    expect(cache.size()).toBe(2)
    expect(cache.get('a')).toBeNull()
    expect(cache.get('c')).toBe(3)
  })

  it('同键更新不触发逐出(回归锚)', () => {
    const cache = new TtlLruCache<number>({ ttlMs: 60000, maxEntries: 1 })
    cache.set('a', 1)
    cache.set('a', 2)
    expect(cache.size()).toBe(1)
    expect(cache.get('a')).toBe(2)
  })
})