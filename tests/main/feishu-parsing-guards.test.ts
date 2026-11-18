// batch 119 — 飞书解析两处入站缺陷
// ①群聊 mentions.some(m => m.id?.open_id) 在 m=null 时 TypeError,
//   先于 extractText 执行且 dedup 已 remember → 消息永久丢(batch118 同型);
// ②post 富文本 zh_cn 只要是对象就无条件选中,{} 空包屏蔽 en_us 可用语言包
//   → 整条消息当空 post 丢弃。

import { describe, expect, it } from 'vitest'
import { parseIncomingMessage } from '../../src/main/services/channels/adapters/feishu/parsing'

const BOT_ID = 'ou_bot_self'

function groupEvent(mentions: unknown[]) {
  return {
    message: {
      message_type: 'text',
      chat_type: 'group',
      content: '{"text":"你好"}',
      mentions,
    },
  } as never
}

function postEvent(content: unknown) {
  return {
    message: {
      message_type: 'post',
      chat_type: 'p2p',
      content: JSON.stringify(content),
    },
  } as never
}

describe('parseIncomingMessage — mentions 畸形元素', () => {
  it('null 元素不抛(缺陷形态: TypeError 消息永久丢)', () => {
    expect(() =>
      parseIncomingMessage(groupEvent([null]), { botOpenId: BOT_ID }),
    ).not.toThrow()
    expect(parseIncomingMessage(groupEvent([null]), { botOpenId: BOT_ID })).toBeNull()
  })

  it('null 与机器人提及混合仍命中', () => {
    const r = parseIncomingMessage(groupEvent([null, { id: { open_id: BOT_ID }, key: '@_user_1', name: 'bot' }]), {
      botOpenId: BOT_ID,
    })
    expect(r).not.toBeNull()
  })

  it('字符串元素同样安全', () => {
    expect(parseIncomingMessage(groupEvent(['garbage']), { botOpenId: BOT_ID })).toBeNull()
  })
})

describe('parseIncomingMessage — post 空语言包回退', () => {
  it('zh_cn 空对象不屏蔽 en_us(缺陷形态: 整条丢弃)', () => {
    const r = parseIncomingMessage(
      postEvent({ zh_cn: {}, en_us: { content: [[{ tag: 'text', text: 'hello' }]] } }),
      {},
    )
    expect(r?.text).toBe('hello')
  })

  it('zh_cn 有内容仍优先(回归锚)', () => {
    const r = parseIncomingMessage(
      postEvent({
        zh_cn: { content: [[{ tag: 'text', text: '中文' }]] },
        en_us: { content: [[{ tag: 'text', text: 'english' }]] },
      }),
      {},
    )
    expect(r?.text).toBe('中文')
  })

  it('无 zh_cn 取首个含 content 语言包(回归锚)', () => {
    const r = parseIncomingMessage(
      postEvent({ en_us: { content: [[{ tag: 'text', text: 'hi' }]] } }),
      {},
    )
    expect(r?.text).toBe('hi')
  })
})