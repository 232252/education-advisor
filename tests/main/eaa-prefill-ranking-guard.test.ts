// batch 136 — prefillScoreCacheFromRanking 畸形 ranking 崩掉排行 IPC
// data?.ranking truthy 即 for-of:ranking:{} 迭代 TypeError、[null] 读
// item.name TypeError;调用点在 handler 内 → 整个 ranking 查询报错。

import { describe, expect, it } from 'vitest'
import { prefillScoreCacheFromRanking } from '../../src/main/ipc/eaa/cache'
import { TtlLruCache } from '../../src/main/services/eaa-cache'

describe('prefillScoreCacheFromRanking — 畸形 ranking 守卫', () => {
  it('ranking:{} 不抛且不写缓存(缺陷形态: for-of TypeError)', () => {
    const cache = new TtlLruCache<unknown>({ ttlMs: 3000, maxEntries: 100 })
    expect(() =>
      prefillScoreCacheFromRanking(cache, { success: true, data: { ranking: {} } } as never),
    ).not.toThrow()
    expect(cache.size()).toBe(0)
  })

  it('ranking:[null] 不抛且不写缓存(缺陷形态: item.name TypeError)', () => {
    const cache = new TtlLruCache<unknown>({ ttlMs: 3000, maxEntries: 100 })
    expect(() =>
      prefillScoreCacheFromRanking(cache, { success: true, data: { ranking: [null] } } as never),
    ).not.toThrow()
    expect(cache.size()).toBe(0)
  })

  it('ranking:"str" 同样防呆', () => {
    const cache = new TtlLruCache<unknown>({ ttlMs: 3000, maxEntries: 100 })
    expect(() =>
      prefillScoreCacheFromRanking(cache, { success: true, data: { ranking: 'x' } } as never),
    ).not.toThrow()
    expect(cache.size()).toBe(0)
  })

  it('混合 null 与合法项只预热合法项', () => {
    const cache = new TtlLruCache<unknown>({ ttlMs: 3000, maxEntries: 100 })
    prefillScoreCacheFromRanking(cache, {
      success: true,
      data: { ranking: [null, { entity_id: 'ent_1', name: '张三', score: 95 }] },
    } as never)
    const hit = cache.get('score:张三') as { data?: { score?: number } } | null
    expect(hit?.data?.score).toBe(95)
  })

  it('合法 ranking 照常预热(回归锚)', () => {
    const cache = new TtlLruCache<unknown>({ ttlMs: 3000, maxEntries: 100 })
    prefillScoreCacheFromRanking(cache, {
      success: true,
      data: { ranking: [{ entity_id: 'ent_1', name: '李四', score: 88 }] },
    } as never)
    const hit = cache.get('score:李四') as { data?: { score?: number } } | null
    expect(hit?.data?.score).toBe(88)
  })
})