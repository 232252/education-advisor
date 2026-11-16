// =============================================================
// batch 70 — QQ 群提及剥离只认纯数字 \d+
// 官方 openid 为 32 位字母数字串,<@!ABC…> 不匹配 → 教师提问带
// 原始提及标记入模;纯@消息剥离失败被当有效提问触发回复。
// 契约: 字母数字 openid 的提及同样剥离。
// =============================================================

import { describe, expect, it } from 'vitest'
import { parseQqDispatchEvent } from '../../../src/main/services/channels/adapters/qq/parsing'

describe('QQ 群提及剥离 — 字母数字 openid', () => {
  it('<@!A1B2C3> 前缀剥离后只剩提问文本', () => {
    const r = parseQqDispatchEvent(
      'GROUP_AT_MESSAGE_CREATE',
      {
        id: 'm1',
        content: '<@!A1B2C3D4E5F6> 今天作业是什么',
        group_openid: 'g1',
        author: { member_openid: 'm1' },
      },
      { allowGroups: true },
    )
    // 缺陷形态: \d+ 不匹配字母数字 → 原文入模
    expect(r?.parsed.text).toBe('今天作业是什么')
  })

  it('纯数字提及剥离不回归', () => {
    const r = parseQqDispatchEvent(
      'GROUP_AT_MESSAGE_CREATE',
      {
        id: 'm2',
        content: '<@!123456> 提问',
        group_openid: 'g1',
        author: { member_openid: 'm1' },
      },
      { allowGroups: true },
    )
    expect(r?.parsed.text).toBe('提问')
  })

  it('纯@消息(无文本)剥离后过滤(不当有效提问)', () => {
    const r = parseQqDispatchEvent(
      'GROUP_AT_MESSAGE_CREATE',
      {
        id: 'm3',
        content: '<@!A1B2C3D4E5F6>',
        group_openid: 'g1',
        author: { member_openid: 'm1' },
      },
      { allowGroups: true },
    )
    expect(r).toBeNull()
  })
})