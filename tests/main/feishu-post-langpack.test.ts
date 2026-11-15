// =============================================================
// batch 27 — 飞书 post 富文本语言包结构解析
// 真实 im.message.receive_v1 的 post content 是语言包:
// {"zh_cn":{"title":...,"content":[[段]]}}。原实现直读顶层
// title/content → 恒空 → 整条消息被当"空 post"丢弃,机器人不响应。
// 既有测试用扁平假形状,从未覆盖真实结构。
// =============================================================

import { describe, expect, it } from 'vitest'
import { parseIncomingMessage } from '../../src/main/services/channels/adapters/feishu/parsing'

function postEvent(content: unknown) {
  return {
    message: {
      message_id: 'om_1',
      chat_id: 'oc_1',
      chat_type: 'p2p',
      message_type: 'post',
      content: JSON.stringify(content),
    },
  }
}

describe('parseIncomingMessage — post 语言包结构', () => {
  it('zh_cn 语言包: 标题+段落文字全部提取', () => {
    const r = parseIncomingMessage(
      postEvent({
        zh_cn: {
          title: '通知',
          content: [
            [{ tag: 'text', text: '第一段' }],
            [
              { tag: 'text', text: '第二段' },
              { tag: 'a', text: '链接', href: 'https://x' },
            ],
          ],
        },
      }),
    )
    expect(r).not.toBeNull()
    expect(r?.text).toBe('通知\n第一段\n第二段链接')
  })

  it('无 zh_cn 时取第一个可用语言包(en_us)', () => {
    const r = parseIncomingMessage(
      postEvent({ en_us: { title: 'Notice', content: [[{ tag: 'text', text: 'hello' }]] } }),
    )
    expect(r?.text).toBe('Notice\nhello')
  })

  it('兼容旧扁平形状(顶层 title/content)', () => {
    const r = parseIncomingMessage(
      postEvent({ title: 'T', content: [[{ tag: 'text', text: 'flat' }]] }),
    )
    expect(r?.text).toBe('T\nflat')
  })

  it('语言包内 img 段跳过,纯图片 post 仍视为空丢弃', () => {
    const r = parseIncomingMessage(
      postEvent({ zh_cn: { title: '', content: [[{ tag: 'img', image_key: 'img_1' }]] } }),
    )
    expect(r).toBeNull()
  })
})