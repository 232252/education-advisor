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