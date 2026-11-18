// batch 119 — 企微 voice/mixed 文本未 trim,空白转写绕过占位
// voice recognition '   ' truthy 通过,纯空白喂 Agent(text 分支有 trim,
// voice 没有);mixed [' ',' '] join 后非空绕过空判。

import { describe, expect, it } from 'vitest'
import { parseWecomMessage } from '../../src/main/services/channels/adapters/wecom/parsing'

function body(extra: Record<string, unknown>) {
  return {
    msgid: 'm1',
    aibotid: 'bot',
    chattype: 'single',
    from: { userid: 'u1' },
    ...extra,
  } as never
}

describe('parseWecomMessage — 空白文本', () => {
  it('voice 纯空白转写回退占位(缺陷形态: 空白喂 Agent)', () => {
    const r = parseWecomMessage(body({ msgtype: 'voice', voice: { content: '   ' } }), 'req-1')
    expect(r?.parsed.text).toBe('[语音消息]')
  })

  it('voice 有文本照常(回归锚)', () => {
    const r = parseWecomMessage(body({ msgtype: 'voice', voice: { content: '你好' } }), 'req-1')
    expect(r?.parsed.text).toBe('你好')
  })

  it('mixed 全空白文本段无附件 → 丢弃(缺陷形态: 空白绕过空判)', () => {
    const r = parseWecomMessage(
      body({
        msgtype: 'mixed',
        mixed: {
          msg_item: [
            { msgtype: 'text', text: { content: ' ' } },
            { msgtype: 'text', text: { content: '  ' } },
          ],
        },
      }),
      'req-1',
    )
    expect(r).toBeNull()
  })

  it('mixed 有实文本照常(回归锚)', () => {
    const r = parseWecomMessage(
      body({
        msgtype: 'mixed',
        mixed: { msg_item: [{ msgtype: 'text', text: { content: '90' } }] },
      }),
      'req-1',
    )
    expect(r?.parsed.text).toBe('90')
  })
})