// =============================================================
// dingtalk parsing — conversationType 数字/字符串两态兼容
//
// 缺陷: str() 只认字符串,上游传数字 2 时返回 '' → 群聊被判成私聊,
// 绕过 allowGroups=false 过滤(教师关掉群聊响应仍被群消息触发)。
// =============================================================

import { describe, expect, it } from 'vitest'
import { parseDingtalkMessage } from '../../src/main/services/channels/adapters/dingtalk/parsing'

function base(overrides: Record<string, unknown> = {}) {
  return {
    msgId: 'm-1',
    senderStaffId: 'staff-1',
    sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=x',
    conversationId: 'cid-1',
    msgtype: 'text',
    text: { content: '你好' },
    ...overrides,
  }
}

describe('parseDingtalkMessage — 会话类型两态', () => {
  it('字符串 "2" 判群聊', () => {
    const p = parseDingtalkMessage(base({ conversationType: '2' }))
    expect(p?.parsed.chatType).toBe('group')
    expect(p?.parsed.chatId).toBe('cid-1')
  })

  it('数字 2 同样判群聊(上游 JSON 数值态)', () => {
    const p = parseDingtalkMessage(base({ conversationType: 2 }))
    expect(p?.parsed.chatType).toBe('group')
    expect(p?.parsed.chatId).toBe('cid-1')
  })

  it('allowGroups=false 时数字 2 的群消息同样被过滤', () => {
    expect(parseDingtalkMessage(base({ conversationType: 2 }), { allowGroups: false })).toBeNull()
    expect(parseDingtalkMessage(base({ conversationType: '2' }), { allowGroups: false })).toBeNull()
  })

  it('数字 1 / 字符串 "1" / 缺省都判私聊', () => {
    for (const v of [1, '1', undefined]) {
      const p = parseDingtalkMessage(base({ conversationType: v }))
      expect(p?.parsed.chatType).toBe('p2p')
      expect(p?.parsed.chatId).toBe('staff-1')
    }
  })
})