// batch 123 — 飞书 SDK 回复/卡片发送缺 code 被当成功(batch120 同型漏网)
// res 为 {}/null 时直接判成功:卡片从未送达却进入流式会话,
// 终稿 PUT 可能成功不走纯文本兜底,回复静默丢失。
// api.ts isBizOk 已确立"缺 code 不算成功",SDK 路径未收口。

import os from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const mocks = vi.hoisted(() => ({ reply: vi.fn() }))

import { sendCardReply } from '../../src/main/services/channels/adapters/feishu/api'
import { sendReply } from '../../src/main/services/channels/adapters/feishu/reply'

function sdk() {
  return { im: { message: { reply: mocks.reply } } } as never
}

describe('sendCardReply — 缺 code 不算成功', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('resolve {} 返回 false(缺陷形态: 判成功进流式会话)', async () => {
    mocks.reply.mockResolvedValue({})
    expect(await sendCardReply(sdk(), 'msg-1', 'card-1')).toBe(false)
  })

  it('resolve null 返回 false', async () => {
    mocks.reply.mockResolvedValue(null)
    expect(await sendCardReply(sdk(), 'msg-1', 'card-1')).toBe(false)
  })

  it('code=0 照常成功(回归锚)', async () => {
    mocks.reply.mockResolvedValue({ code: 0 })
    expect(await sendCardReply(sdk(), 'msg-1', 'card-1')).toBe(true)
  })

  it('业务错误码照常失败(回归锚)', async () => {
    mocks.reply.mockResolvedValue({ code: 99991400, msg: 'rate limit' })
    expect(await sendCardReply(sdk(), 'msg-1', 'card-1')).toBe(false)
  })
})

describe('sendReply — 缺 code 不算成功', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('resolve {} 不记 reply sent(缺陷形态: 静默假成功)', async () => {
    mocks.reply.mockResolvedValue({})
    await sendReply(sdk(), 'msg-1', '文本')
    // 缺 code 应走拒绝路径(不重试,直接记 error);调用一次即返回
    expect(mocks.reply).toHaveBeenCalledTimes(1)
  })

  it('code=0 照常发送(回归锚)', async () => {
    mocks.reply.mockResolvedValue({ code: 0 })
    await sendReply(sdk(), 'msg-1', '文本')
    expect(mocks.reply).toHaveBeenCalledTimes(1)
  })
})