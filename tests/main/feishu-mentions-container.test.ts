// batch 120 — feishu mentions 容器非数组 → 解析抛错消息永久丢
// msg.mentions ?? [] 只兜 null/undefined;{} 或字符串时 .some/.map TypeError,
// 异常在 dedup.remember 之后,重投被跳过(batch118/119 同型容器级)。

import { describe, expect, it } from 'vitest'
import { parseIncomingMessage } from '../../src/main/services/channels/adapters/feishu/parsing'
import { extractText } from '../../src/main/services/feishu/message-utils'

function event(mentions: unknown, chatType = 'p2p') {
  return {
    message: {
      message_type: 'text',
      chat_type: chatType,
      content: '{"text":"你好"}',
      mentions,
    },
  } as never
}

describe('mentions 容器级守卫', () => {
  it('p2p mentions 为对象不抛且正常提取(缺陷形态: .map TypeError)', () => {
    expect(() => parseIncomingMessage(event({}))).not.toThrow()
    expect(parseIncomingMessage(event({}))?.text).toBe('你好')
  })

  it('p2p mentions 为字符串同样安全', () => {
    expect(parseIncomingMessage(event('garbage'))?.text).toBe('你好')
  })

  it('群聊 mentions 为对象不抛且保守忽略', () => {
    expect(() =>
      parseIncomingMessage(event({}, 'group'), { botOpenId: 'ou_bot' }),
    ).not.toThrow()
    expect(parseIncomingMessage(event({}, 'group'), { botOpenId: 'ou_bot' })).toBeNull()
  })

  it('extractText 直调非数组 mentions 同样安全', () => {
    expect(() => extractText('{"text":"你好"}', {} as never)).not.toThrow()
    expect(extractText('{"text":"你好"}', {} as never)).toBe('你好')
  })

  it('合法数组行为不变(回归锚)', () => {
    const r = parseIncomingMessage(
      event([{ id: { open_id: 'ou_bot' }, key: '@_user_1', name: 'bot' }], 'group'),
      { botOpenId: 'ou_bot' },
    )
    expect(r).not.toBeNull()
  })
})