// =============================================================
// batch 83 — 企微 mixed 多段文本须分隔拼接(功能丢失)
// parsing.ts texts.join('') 把多条 text 段粘连,"90"+"100"→"90100"
// 喂给 Agent,成绩/指令语义损坏。契约: 多段以换行分隔。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { parseWecomMessage } from '../../../src/main/services/channels/adapters/wecom/parsing'

function mixedBody(contents: string[]) {
  return {
    msgid: 'm1',
    chattype: 'single',
    chatid: 'c1',
    from: { userid: 'u1' },
    msgtype: 'mixed',
    mixed: {
      msg_item: contents.map((c) => ({ msgtype: 'text', text: { content: c } })),
    },
  }
}

describe('wecom mixed — 多段文本分隔', () => {
  it('两条 text 段以换行分隔(不粘连)', () => {
    const r = parseWecomMessage(mixedBody(['90', '100']), 'req-1')
    expect(r?.parsed.text).toBe('90\n100')
  })

  it('单段文本原样(回归锚)', () => {
    const r = parseWecomMessage(mixedBody(['你好']), 'req-1')
    expect(r?.parsed.text).toBe('你好')
  })
})