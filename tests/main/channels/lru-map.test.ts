// =============================================================
// runtime/lru-map — 带「访问刷新热度」的有上限 Map(真 LRU)
//
// 背景(batch201):各渠道引擎里已有 6 处手写同一段逻辑(命中 delete+set 刷新、
// 超上限逐出最久未用),而合并带入的新缓存(微信 typing ticket、小艺会话表)
// 是无上限 Map。新增缓存统一用本实现,不再各写一份。
//
// 契约:
//   1) get 命中刷新热度;set 对已存在的键也刷新热度;
//   2) 超上限时逐出最久未使用的键,而不是最早插入的键;
//   3) max 必须是有限正数(NaN/Infinity/0 会让上限失效 → 内存无界)。
// =============================================================

import { describe, expect, it } from 'vitest'

import { LruMap } from '../../../src/main/services/channels/runtime/lru-map'

describe('LruMap', () => {
  it('get 命中刷新热度: 常被读取的键不会被逐出(区别于 FIFO)', () => {
    const lru = new LruMap<number>(3)
    lru.set('a', 1).set('b', 2).set('c', 3)
    lru.get('a') // a 变为最新
    lru.set('d', 4) // 超上限 → 逐出最久未用的 b
    expect([...lru.keys()]).toEqual(['c', 'a', 'd'])
    expect(lru.get('b')).toBeUndefined()
    expect(lru.size).toBe(3)
  })

  it('set 对已存在的键刷新热度且不超上限', () => {
    const lru = new LruMap<number>(2)
    lru.set('a', 1).set('b', 2)
    lru.set('a', 10)
    expect(lru.size).toBe(2)
    lru.set('c', 3) // 逐出 b(b 比 a 旧)
    expect(lru.has('a')).toBe(true)
    expect(lru.has('b')).toBe(false)
    expect(lru.get('a')).toBe(10)
  })

  it('has 不刷新热度;delete / clear 正常', () => {
    const lru = new LruMap<number>(2)
    lru.set('a', 1).set('b', 2)
    lru.has('a')
    lru.set('c', 3)
    expect(lru.has('a'), 'has 不应刷新热度,a 应被逐出').toBe(false)
    expect(lru.delete('c')).toBe(true)
    expect(lru.delete('nope')).toBe(false)
    lru.clear()
    expect(lru.size).toBe(0)
  })

  it('max 必须是有限正数', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new LruMap<number>(bad), String(bad)).toThrow(/有限正整数/)
    }
    expect(() => new LruMap<number>(1.5), '非整数上限同样拒绝').toThrow(/有限正整数/)
  })

  it('一批写入超过上限: 只保留最新的 max 个', () => {
    const lru = new LruMap<number>(100)
    for (let i = 0; i < 1000; i++) lru.set(`k${i}`, i)
    expect(lru.size).toBe(100)
    expect(lru.has('k999')).toBe(true)
    expect(lru.has('k0')).toBe(false)
  })
})
