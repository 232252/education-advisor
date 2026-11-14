// =============================================================
// weixin parsing — 缺 msg_id 时消息标识必须逐条唯一
//
// 缺陷: providerMessageId 回退到 context_token(会话级稳定值),
// connection.ts 按 providerMessageId 去重 → 同会话第二条起被
// 静默丢弃。缺 msg_id/message_id 时应回退到逐条唯一的合成 id。
// =============================================================

import { describe, expect, it } from 'vitest'
import { parseWeixinMessage } from '../../src/main/services/channels/adapters/weixin/parsing'

function rawMsg(text: string, extra: Record<string, unknown> = {}) {
  return {
    message_type: 1, // WEIXIN_MSG_TYPE_USER
    from_user_id: 'user1@im',
    context_token: 'ctx-stable',
    item_list: [{ type: 1, text_item: { text } }],
    ...extra,
  }
}

describe('parseWeixinMessage — 消息标识回退链', () => {
  it('有 msg_id 时原样使用', () => {
    const p = parseWeixinMessage(rawMsg('你好', { msg_id: 'm-001' }), 1000)
    expect(p?.inbound.providerMessageId).toBe('m-001')
  })

  it('缺 msg_id 有 message_id 时使用 message_id', () => {
    const p = parseWeixinMessage(rawMsg('你好', { message_id: 'm-002' }), 1000)
    expect(p?.inbound.providerMessageId).toBe('m-002')
  })

  it('两者皆缺:同会话两条消息的标识必须不同(否则被去重丢弃)', () => {
    const a = parseWeixinMessage(rawMsg('第一条'), 1000)
    const b = parseWeixinMessage(rawMsg('第二条'), 1000) // 同一毫秒到达
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(a?.inbound.providerMessageId).not.toBe(b?.inbound.providerMessageId)
    // 也不得直接等于会话级 context_token
    expect(a?.inbound.providerMessageId).not.toBe('ctx-stable')
  })

  it('回退标识仍保留会话与时间信息(可诊断)', () => {
    const p = parseWeixinMessage(rawMsg('你好'), 12345)
    expect(p?.inbound.providerMessageId).toContain('user1@im')
    expect(p?.inbound.providerMessageId).toContain('12345')
  })
})