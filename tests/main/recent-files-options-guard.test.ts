// batch 119 — RecentFilesStore perChat/ttlMs 未校验(与 maxChats 不对称)
// perChat:-1 时 slice(0,-1) 每次 note 净增一条 → 无界增长;
// ttlMs:NaN 时 fresh 恒 false 记忆全失效且 prune 永不清过期。

import { describe, expect, it } from 'vitest'
import { RecentFilesStore } from '../../src/main/services/channels/runtime/recent-files'

describe('RecentFilesStore — 非法选项防呆', () => {
  it('perChat:-1 回退默认上限(缺陷形态: 无界增长)', () => {
    const store = new RecentFilesStore({ perChat: -1 })
    const at = 1_000_000
    for (let i = 0; i < 100; i++) {
      store.note('chat-1', { name: `f${i}`, path: `/tmp/f${i}` }, at + i)
    }
    expect(store.fresh('chat-1', at + 200).length).toBeLessThanOrEqual(5)
  })

  it('perChat:NaN/0 同样回退', () => {
    for (const bad of [Number.NaN, 0]) {
      const store = new RecentFilesStore({ perChat: bad })
      const at = 1_000_000
      for (let i = 0; i < 20; i++) {
        store.note('c', { name: `f${i}`, path: `/tmp/f${i}` }, at + i)
      }
      expect(store.fresh('c', at + 100).length).toBeLessThanOrEqual(5)
    }
  })

  it('ttlMs:NaN 回退默认(缺陷形态: 记忆全失效)', () => {
    const store = new RecentFilesStore({ ttlMs: Number.NaN })
    const at = 1_000_000
    store.note('c', { name: 'f', path: '/tmp/f' }, at)
    expect(store.fresh('c', at + 1000)).toHaveLength(1)
  })

  it('合法选项行为不变(回归锚)', () => {
    const store = new RecentFilesStore({ perChat: 2, ttlMs: 1000 })
    const at = 1_000_000
    store.note('c', { name: 'a', path: '/a' }, at)
    store.note('c', { name: 'b', path: '/b' }, at + 1)
    store.note('c', { name: 'c', path: '/c' }, at + 2)
    expect(store.fresh('c', at + 3)).toHaveLength(2)
    expect(store.fresh('c', at + 5000)).toHaveLength(0)
  })
})