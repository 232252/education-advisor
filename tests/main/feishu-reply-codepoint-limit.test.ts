// batch 128 — sendReply 误报"已截断":UTF-16 判长+码点截断口径错位
// text.length>4000(UTF-16 单元)触发截断,但 [...text].slice(0,4000) 按码点:
// 2001 个 emoji(4002 单元、2001 码点)全量保留却被追加"已截断",
// 误导教师以为答案不完整。契约: 判长与截断同按码点。

import os from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const mocks = vi.hoisted(() => ({ reply: vi.fn() }))

import { sendReply } from '../../src/main/services/channels/adapters/feishu/reply'

function sdk() {
  return { im: { message: { reply: mocks.reply } } } as never
}

function sentText(): string {
  const call = mocks.reply.mock.calls[0]![0] as { data: { content: string } }
  return (JSON.parse(call.data.content) as { text: string }).text
}

describe('sendReply — 码点判长', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.reply.mockResolvedValue({ code: 0 })
  })

  it('2001 个 emoji(4002 UTF-16 单元)不报截断(缺陷形态: 误追加)', async () => {
    const text = '😀'.repeat(2001)
    await sendReply(sdk(), 'msg-1', text)
    expect(sentText()).toBe(text)
    expect(sentText()).not.toContain('截断')
  })

  it('4001 个码点照常截断(回归锚)', async () => {
    const text = '😀'.repeat(4001)
    await sendReply(sdk(), 'msg-1', text)
    expect(sentText()).toContain('截断')
    expect([...sentText().split('\n…(已截断)')[0]].length).toBe(4000)
  })

  it('ASCII 长文本截断行为不变(回归锚)', async () => {
    await sendReply(sdk(), 'msg-1', 'a'.repeat(5000))
    expect(sentText()).toContain('截断')
  })

  it('短文本原样(回归锚)', async () => {
    await sendReply(sdk(), 'msg-1', '短文本')
    expect(sentText()).toBe('短文本')
  })
})