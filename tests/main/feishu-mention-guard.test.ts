// =============================================================
// batch 72 — 飞书群聊@判定必须比对机器人身份
// 旧实现只查 mentions 非空: 群里@任何他人也触发机器人回复(误响应)。
// 契约: 已知 botOpenId 时群聊必须 mentions 里含机器人 open_id;
// botOpenId 未知(身份接口失败/未就绪)时保守忽略群聊(fail-closed)。
// p2p 私聊不受影响;allowGroups=false 仍忽略全部群聊。
// =============================================================

import { describe, expect, it } from 'vitest'
import { parseIncomingMessage } from '../../src/main/services/channels/adapters/feishu/parsing'
import type { FeishuMessageEvent } from '../../src/main/services/channels/adapters/feishu/types'

const BOT_ID = 'ou_bot_self'

function groupEvent(mentions: Array<{ key: string; name: string; id?: Record<string, string> }>) {
  return {
    message: {
      message_id: 'mid_g1',
      chat_id: 'oc_group',
      chat_type: 'group',
      message_type: 'text',
      content: JSON.stringify({ text: '@_user_1 你好' }),
      mentions,
    },
    sender: { sender_id: { open_id: 'ou_user' }, sender_type: 'user' },
  } as FeishuMessageEvent
}

const MENTION_BOT = { key: '@_user_1', name: '教育参谋', id: { open_id: BOT_ID } }
const MENTION_OTHER = { key: '@_user_1', name: '王老师', id: { open_id: 'ou_teacher' } }
const MENTION_NO_ID = { key: '@_user_1', name: '某人' }

describe('parseIncomingMessage — 群聊@必须命中机器人', () => {
  it('群聊@他人(非机器人) → 忽略', () => {
    expect(parseIncomingMessage(groupEvent([MENTION_OTHER]), { botOpenId: BOT_ID })).toBeNull()
  })

  it('群聊@机器人 → 处理', () => {
    const r = parseIncomingMessage(groupEvent([MENTION_BOT]), { botOpenId: BOT_ID })
    expect(r).not.toBeNull()
    expect(r?.chatType).toBe('group')
  })

  it('群聊同时@他人和机器人 → 处理', () => {
    const r = parseIncomingMessage(groupEvent([MENTION_OTHER, MENTION_BOT]), { botOpenId: BOT_ID })
    expect(r).not.toBeNull()
  })

  it('botOpenId 未知时群聊保守忽略(fail-closed)', () => {
    expect(parseIncomingMessage(groupEvent([MENTION_BOT]), {})).toBeNull()
    expect(parseIncomingMessage(groupEvent([MENTION_BOT]), { botOpenId: '' })).toBeNull()
  })

  it('提及缺 id 字段 → 无法确认是机器人,忽略', () => {
    expect(parseIncomingMessage(groupEvent([MENTION_NO_ID]), { botOpenId: BOT_ID })).toBeNull()
  })

  it('群聊无 @ → 忽略(回归锚)', () => {
    expect(parseIncomingMessage(groupEvent([]), { botOpenId: BOT_ID })).toBeNull()
  })

  it('allowGroups=false → 即使@机器人也忽略(回归锚)', () => {
    expect(
      parseIncomingMessage(groupEvent([MENTION_BOT]), { botOpenId: BOT_ID, allowGroups: false }),
    ).toBeNull()
  })

  it('p2p 私聊不受身份校验影响(回归锚)', () => {
    const ev = groupEvent([])
    ev.message!.chat_type = 'p2p'
    ev.message!.content = JSON.stringify({ text: '你好' })
    const r = parseIncomingMessage(ev, { botOpenId: BOT_ID })
    expect(r).not.toBeNull()
    expect(r?.text).toBe('你好')
  })
})