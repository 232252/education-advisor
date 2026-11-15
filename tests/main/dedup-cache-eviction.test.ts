// =============================================================
// MessageDedupCache — 重复 remember 不得破坏淘汰语义
//
// 缺陷: 重复 remember 同 id 使 order 存双份,FIFO 逐出旧份时
// 误删 Set 中仍有效的 id → cap=1 连记两次 x 后 has(x)=false,
// 重投消息被二次处理。契约: 重复记录刷新位置或不重复入队。
// =============================================================

import { describe, expect, it } from 'vitest'
import { MessageDedupCache } from '../../src/main/services/channels/runtime/dedup-cache'

describe('MessageDedupCache — 重复与淘汰', () => {
  it('cap=1 重复 remember 同 id 后仍 has', () => {
    const c = new MessageDedupCache(1)
    c.remember('x')
    c.remember('x')
    expect(c.has('x')).toBe(true)
  })

  it('cap=2 重复后新 id 淘汰旧 id,不误删仍在缓存的 id', () => {
    const c = new MessageDedupCache(2)
    c.remember('a')
    c.remember('a') // 重复
    c.remember('b')
    // a 或 b 至少应保留最近 remember 的 b;a 被淘汰可接受,但 b 必须在
    expect(c.has('b')).toBe(true)
    c.remember('c')
    expect(c.has('c')).toBe(true)
    // b 是次新,不应被 c 挤掉(cap=2 应容 b+c 或 a 已淘汰后的 b+c)
    expect(c.has('b')).toBe(true)
  })

  it('常规 FIFO 淘汰行为不变', () => {
    const c = new MessageDedupCache(2)
    c.remember('a')
    c.remember('b')
    c.remember('c')
    expect(c.has('a')).toBe(false)
    expect(c.has('b')).toBe(true)
    expect(c.has('c')).toBe(true)
  })
})