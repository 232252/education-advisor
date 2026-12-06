// =============================================================
// remote-status-text — 访问钥匙的使用情况文案(弹层与设置分区共用)
// 时间按本机时区、固定格式输出:不随界面语言变,也不受系统区域设置影响。
// =============================================================

import { describe, expect, it } from 'vitest'
import { remoteKeyUsageText } from '../../../src/renderer/lib/remote-status-text'

const t = (_key: string, fallback: string) => fallback

describe('remoteKeyUsageText', () => {
  it('没有钥匙时不给文案', () => {
    expect(remoteKeyUsageText(undefined, t)).toBeNull()
    expect(remoteKeyUsageText({ present: false }, t)).toBeNull()
    expect(remoteKeyUsageText('garbage', t)).toBeNull()
  })

  it('生成后还没用过', () => {
    expect(remoteKeyUsageText({ present: true, lastUsedAt: null }, t)).toBe('已生成，还没用过')
  })

  it('用过之后给出最近使用的本地时间(年-月-日 时:分)', () => {
    const lastUsedAt = new Date(2026, 11, 6, 21, 30).getTime()
    expect(remoteKeyUsageText({ present: true, lastUsedAt }, t)).toBe('已生成，最近使用 2026-12-06 21:30')
    // 个位月、日、时、分补零
    const early = new Date(2026, 0, 2, 3, 4).getTime()
    expect(remoteKeyUsageText({ present: true, lastUsedAt: early }, t)).toBe('已生成，最近使用 2026-01-02 03:04')
  })

  it('lastUsedAt 不是合法时间时按还没用过处理', () => {
    expect(remoteKeyUsageText({ present: true, lastUsedAt: Number.NaN }, t)).toBe('已生成，还没用过')
    expect(remoteKeyUsageText({ present: true, lastUsedAt: 'yesterday' }, t)).toBe('已生成，还没用过')
  })
})
