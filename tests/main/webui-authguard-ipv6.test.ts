// =============================================================
// batch 89 — 认证限流必须按 IPv6 /64 前缀计数
// 缺陷: fails 键为完整地址,同一 /64 内换地址即重置 12 次额度,
// 攻击者持有一个 /64(常规分配)即可无限爆破令牌。
// 契约: 同 /64 的失败共享额度;不同 /64 互不影响;IPv4 口径不变。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAuthGuard } from '../../src/main/services/webui/security'

describe('createAuthGuard — IPv6 /64 限流', () => {
  it('同 /64 换地址不重置失败额度', () => {
    const guard = createAuthGuard()
    for (let i = 0; i < 12; i++) guard.fail('2001:db8:1:2::1')
    expect(guard.blocked('2001:db8:1:2::1')).toBe(true)
    // 同 /64 的另一个地址必须同样被锁
    expect(guard.blocked('2001:db8:1:2::2')).toBe(true)
    expect(guard.blocked('2001:db8:1:2::abcd')).toBe(true)
  })

  it('不同 /64 互不影响', () => {
    const guard = createAuthGuard()
    for (let i = 0; i < 12; i++) guard.fail('2001:db8:1:2::1')
    expect(guard.blocked('2001:db8:1:3::1')).toBe(false)
  })

  it('成功认证清除同 /64 计数', () => {
    const guard = createAuthGuard()
    for (let i = 0; i < 5; i++) guard.fail('2001:db8:1:2::1')
    guard.ok('2001:db8:1:2::9')
    for (let i = 0; i < 11; i++) guard.fail('2001:db8:1:2::2')
    expect(guard.blocked('2001:db8:1:2::1')).toBe(false)
  })

  it('IPv4 逐地址口径不变(回归锚)', () => {
    const guard = createAuthGuard()
    for (let i = 0; i < 12; i++) guard.fail('192.168.1.10')
    expect(guard.blocked('192.168.1.10')).toBe(true)
    expect(guard.blocked('192.168.1.11')).toBe(false)
  })

  it('IPv4 映射地址与裸 IPv4 同键(回归锚)', () => {
    const guard = createAuthGuard()
    for (let i = 0; i < 12; i++) guard.fail('::ffff:192.168.1.10')
    expect(guard.blocked('192.168.1.10')).toBe(true)
  })
})

// batch251:失败计数以前只增不减(只有同来源认证成功、或锁过期才清)。教师手机书签里存着旧令牌时,
// 每次从书签打开算一次失败,隔几天攒满 12 次就被锁 30 秒——这期间连对的链接也 429。
// 契约:失败计数按时间窗,隔了超过窗口再错从头数起。
describe('createAuthGuard — 失败计数按时间窗', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('隔了超过窗口再错:从头数起,零星的旧失败攒不成锁', () => {
    const guard = createAuthGuard()
    for (let i = 0; i < 11; i++) guard.fail('192.168.1.10')
    vi.setSystemTime(Date.now() + 6 * 60 * 1000)
    guard.fail('192.168.1.10')
    expect(guard.blocked('192.168.1.10')).toBe(false)
  })

  it('窗口内攒满 12 次照锁;锁过期后从头数', () => {
    const guard = createAuthGuard()
    for (let i = 0; i < 12; i++) {
      guard.fail('192.168.1.10')
      vi.setSystemTime(Date.now() + 1000)
    }
    expect(guard.blocked('192.168.1.10')).toBe(true)
    vi.setSystemTime(Date.now() + 31_000)
    expect(guard.blocked('192.168.1.10')).toBe(false)
    for (let i = 0; i < 11; i++) guard.fail('192.168.1.10')
    expect(guard.blocked('192.168.1.10')).toBe(false)
  })

  it('窗口是滑动的:持续在错就一直累计', () => {
    const guard = createAuthGuard()
    for (let i = 0; i < 11; i++) {
      guard.fail('192.168.1.10')
      expect(guard.blocked('192.168.1.10')).toBe(false)
      vi.setSystemTime(Date.now() + 4 * 60 * 1000)
    }
    // 每次都离上一次不到窗口:第 12 次照样锁(锁只有 30 秒,要在锁过期之前看)
    guard.fail('192.168.1.10')
    expect(guard.blocked('192.168.1.10')).toBe(true)
  })
})
