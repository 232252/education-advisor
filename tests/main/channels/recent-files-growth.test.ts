// =============================================================
// batch 46 — RecentFilesStore 会话记忆不得无界增长
// byChat Map 只增不减: 长期运行的渠道进程每个新 chatId 都留一条,
// 群聊机器人一年可积累数万会话 → 内存泄漏。
// 契约: ①note 时机会式清理全员过期的会话条目;
//       ②会话数超上限时按最旧记录逐出(仍新鲜的也逐,防活跃洪泛)。
// =============================================================

import { describe, expect, it } from 'vitest'
import { RecentFilesStore } from '../../../src/main/services/channels/runtime/recent-files'

describe('RecentFilesStore — 增长上限', () => {
  it('note 时清理全员过期的会话条目', () => {
    const store = new RecentFilesStore({ ttlMs: 1000 })
    const t0 = 1_000_000
    store.note('chat-old', { name: 'a.xlsx', path: '/tmp/a.xlsx' }, t0)
    expect(store.chatCount()).toBe(1)

    // 很久之后另一个会话来文件 → 旧会话应被机会式清理
    store.note('chat-new', { name: 'b.xlsx', path: '/tmp/b.xlsx' }, t0 + 10_000)
    expect(store.chatCount()).toBe(1)
    expect(store.fresh('chat-old', t0 + 10_000)).toEqual([])
    expect(store.fresh('chat-new', t0 + 10_000)).toHaveLength(1)
  })

  it('会话数超上限时按最旧记录逐出', () => {
    const store = new RecentFilesStore({ ttlMs: 60_000, maxChats: 3 })
    const t0 = 1_000_000
    store.note('c1', { name: '1', path: '/1' }, t0)
    store.note('c2', { name: '2', path: '/2' }, t0 + 1)
    store.note('c3', { name: '3', path: '/3' }, t0 + 2)
    // 全部仍新鲜,但第 4 个会话触发上限逐出最旧的 c1
    store.note('c4', { name: '4', path: '/4' }, t0 + 3)
    expect(store.chatCount()).toBe(3)
    expect(store.fresh('c1', t0 + 3)).toEqual([])
    expect(store.fresh('c4', t0 + 3)).toHaveLength(1)
  })

  it('batch58: 活跃会话刷新后不被逐出(真 LRU,非伪重插)', () => {
    const store = new RecentFilesStore({ ttlMs: 60_000, maxChats: 2 })
    const t0 = 1_000_000
    store.note('a', { name: 'a1', path: '/a1' }, t0)
    store.note('b', { name: 'b1', path: '/b1' }, t0 + 1)
    // a 再次活跃(最新使用晚于 b) — Map.set 对已有键不改插入序,
    // 伪 LRU 会把 a 当最旧逐出;契约应按最近使用逐出 b。
    store.note('a', { name: 'a2', path: '/a2' }, t0 + 2)
    store.note('c', { name: 'c1', path: '/c1' }, t0 + 3)
    expect(store.chatCount()).toBe(2)
    // a 保留两条文件记录(a2 最新在前),会话本身不得被逐出
    expect(store.fresh('a', t0 + 3).map((f) => f.name)).toEqual(['a2', 'a1'])
    expect(store.fresh('c', t0 + 3)).toHaveLength(1)
    expect(store.fresh('b', t0 + 3)).toEqual([])
  })

  it('默认上限存在且逐出不影响最近会话的 fresh 结果', () => {
    const store = new RecentFilesStore()
    const t0 = 1_000_000
    // 默认上限应为有限正数(防呆: 不允许 Infinity/0)
    for (let i = 0; i < 600; i++) {
      store.note(`chat-${i}`, { name: `f${i}`, path: `/f${i}` }, t0 + i)
    }
    expect(store.chatCount()).toBeLessThanOrEqual(512)
    expect(store.fresh('chat-599', t0 + 600)).toHaveLength(1)
  })
})