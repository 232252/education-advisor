// batch 118 — 飞书流式卡片终稿 PUT 失败被吞,最终答案丢失无降级
// finalize/fail 中 updateCardElement 返回值被忽略,失败(限流/权限)后仍
// closeCardStream,卡片停在旧文本。api 契约"失败返回 false 由调用方降级",
// weixin 已有同型兜底,feishu 漏网。修复: PUT false 时 sendReply 纯文本兜底。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createStreamingCard: vi.fn(),
  sendCardReply: vi.fn(),
  updateCardElement: vi.fn(),
  closeCardStream: vi.fn(),
  sendReply: vi.fn(),
}))

vi.mock('../../src/main/services/channels/adapters/feishu/api', () => ({
  createStreamingCard: mocks.createStreamingCard,
  sendCardReply: mocks.sendCardReply,
  updateCardElement: mocks.updateCardElement,
  closeCardStream: mocks.closeCardStream,
}))
vi.mock('../../src/main/services/channels/adapters/feishu/reply', () => ({
  sendReply: mocks.sendReply,
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))

import { createReplySession } from '../../src/main/services/channels/adapters/feishu/reply-session'

const deps = {
  getSdkClient: () => ({}) as never,
  getAccessToken: async () => 'token-x',
}

describe('飞书流式终稿 — PUT 失败降级', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createStreamingCard.mockResolvedValue('card-1')
    mocks.sendCardReply.mockResolvedValue(true)
    mocks.closeCardStream.mockResolvedValue(true)
    mocks.sendReply.mockResolvedValue(undefined)
  })

  it('finalize 终稿 PUT 失败 → 纯文本兜底(缺陷形态: 答案丢失)', async () => {
    mocks.updateCardElement.mockResolvedValue(false)
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.finalize('最终答案文本')
    expect(mocks.sendReply).toHaveBeenCalledWith(expect.anything(), 'msg-1', '最终答案文本')
  })

  it('fail 错误 PUT 失败 → 纯文本兜底', async () => {
    mocks.updateCardElement.mockResolvedValue(false)
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.fail('执行出错')
    expect(mocks.sendReply).toHaveBeenCalledWith(expect.anything(), 'msg-1', '执行出错')
  })

  it('PUT 成功不重复发纯文本(回归锚)', async () => {
    mocks.updateCardElement.mockResolvedValue(true)
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.finalize('最终答案文本')
    expect(mocks.sendReply).not.toHaveBeenCalled()
    expect(mocks.closeCardStream).toHaveBeenCalled()
  })
})