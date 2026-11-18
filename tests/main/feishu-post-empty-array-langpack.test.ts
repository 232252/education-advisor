// batch 124 — post 解析空 content 数组语言包遮蔽可用语言包
// batch119 修了 zh_cn:{} 空包,但回退循环只要求 Array.isArray(content),
// en_us:{content:[]} 空数组包仍优先于后面有文字的 ja_jp 被选中,
// 整条消息按空 post 丢弃。

import { describe, expect, it } from 'vitest'
import { parseIncomingMessage } from '../../src/main/services/channels/adapters/feishu/parsing'

function postEvent(content: unknown) {
  return {
    message: {
      message_type: 'post',
      chat_type: 'p2p',
      content: JSON.stringify(content),
    },
  } as never
}

describe('post 语言包 — 空数组不遮蔽', () => {
  it('en_us 空数组不屏蔽 ja_jp 有文字包(缺陷形态: 整条丢弃)', () => {
    const r = parseIncomingMessage(
      postEvent({
        zh_cn: {},
        en_us: { content: [] },
        ja_jp: { content: [[{ tag: 'text', text: '你好' }]] },
      }),
      {},
    )
    expect(r).not.toBeNull()
    expect(r?.text).toBe('你好')
  })

  it('zh_cn 空数组同样不优先(一致性)', () => {
    const r = parseIncomingMessage(
      postEvent({
        zh_cn: { content: [] },
        en_us: { content: [[{ tag: 'text', text: 'hello' }]] },
      }),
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

  it('仅标题的语言包仍可用(回归锚)', () => {
    const r = parseIncomingMessage(postEvent({ en_us: { title: '标题文字' } }), {})
    expect(r?.text).toBe('标题文字')
  })
})