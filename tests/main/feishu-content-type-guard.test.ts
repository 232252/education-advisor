// batch 122 — extractText 非字符串 content → TypeError 消息永久丢
// catch { raw = content } 后仅 if(!raw) return '';content 为对象/数字时
// raw 为真值非字符串,cleaned.trim() TypeError。dedup 已 remember,
// 重投被跳过(batch118/120 同型,content 本体漏网)。

import { describe, expect, it } from 'vitest'
import { extractText } from '../../src/main/services/feishu/message-utils'

describe('extractText — content 本体类型守卫', () => {
  it.each([{}, 123, true, []])('content=%s 非字符串不抛且返回空串', (bad) => {
    expect(() => extractText(bad as never, [])).not.toThrow()
    expect(extractText(bad as never, [])).toBe('')
  })

  it('合法字符串 content 行为不变(回归锚)', () => {
    expect(extractText('{"text":"你好"}', [])).toBe('你好')
    expect(extractText('纯文本', [])).toBe('纯文本')
  })

  it('空串/undefined 返回空串(回归锚)', () => {
    expect(extractText('', [])).toBe('')
    expect(extractText(undefined as never, [])).toBe('')
  })
})