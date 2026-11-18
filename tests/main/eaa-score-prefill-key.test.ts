// =============================================================
// batch 99 — prefillScoreCacheFromRanking 裸名键(batch32 读侧已改
// score: 前缀,预热漏网): ① 预热永不命中(读侧查 score:张三,预热写
// 张三),每次 eaa:score 仍 spawn 二进制;② 名为 hist:张三 的学生
// 预热写 hist:张三 → 污染张三的 history 缓存,3s 内时间线返回分数对象。
// 契约: 预热键与读侧同口径 score:${safeName};hist: 键不被预热触碰。
// =============================================================

import { describe, expect, it } from 'vitest'
import { prefillScoreCacheFromRanking } from '../../src/main/ipc/eaa/cache'
import { TtlLruCache } from '../../src/main/services/eaa-cache'

function rankingResult(items: Array<{ name: string; score: number }>) {
  return {
    success: true,
    data: {
      ranking: items.map((i) => ({ entity_id: `ent_${i.name}`, name: i.name, score: i.score })),
    },
  } as never
}

describe('prefillScoreCacheFromRanking — 键口径', () => {
  it('预热后读侧键 score:张三 命中(缺陷形态: 裸名键永不命中)', () => {
    const cache = new TtlLruCache<unknown>({ ttlMs: 3000, maxEntries: 100 })
    prefillScoreCacheFromRanking(cache, rankingResult([{ name: '张三', score: 95 }]))
    const hit = cache.get('score:张三') as { data?: { score?: number } } | null
    expect(hit).toBeTruthy()
    expect(hit?.data?.score).toBe(95)
  })

  it('名为 hist:张三 的学生预热不污染张三的 history 键', () => {
    const cache = new TtlLruCache<unknown>({ ttlMs: 3000, maxEntries: 100 })
    prefillScoreCacheFromRanking(cache, rankingResult([{ name: 'hist:张三', score: 80 }]))
    expect(cache.get('hist:张三')).toBeNull()
    const hit = cache.get('score:hist:张三') as { data?: { score?: number } } | null
    expect(hit?.data?.score).toBe(80)
  })

  it('失败信封/空排名不预热(回归锚)', () => {
    const cache = new TtlLruCache<unknown>({ ttlMs: 3000, maxEntries: 100 })
    prefillScoreCacheFromRanking(cache, { success: false } as never)
    prefillScoreCacheFromRanking(cache, null)
    prefillScoreCacheFromRanking(cache, { success: true, data: {} } as never)
    expect(cache.get('score:张三')).toBeNull()
  })
})
