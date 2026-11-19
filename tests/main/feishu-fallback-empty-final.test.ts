// batch 129 — 飞书纯文本降级会话空终稿原样发空串
// 卡片会话 finalize 有 '(完成)' 兜底,降级路径直接 sendReply(finalText);
// Agent 返回空串时发空文本消息飞书拒收,用户只见占位无答案。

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

describe('降级会话 — 空终稿兜底', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createStreamingCard.mockResolvedValue(null) // 卡片创建失败走降级
    mocks.sendReply.mockResolvedValue(undefined)
  })

  it('空终稿发 (完成) 而非空串(缺陷形态: 空消息被拒收)', async () => {
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.finalize('')
    const lastCall = mocks.sendReply.mock.calls[mocks.sendReply.mock.calls.length - 1]!
    expect(lastCall[2]).toBe('(完成)')
  })

  it('非空终稿原样发送(回归锚)', async () => {
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.finalize('最终答案')
    const lastCall = mocks.sendReply.mock.calls[mocks.sendReply.mock.calls.length - 1]!
    expect(lastCall[2]).toBe('最终答案')
  })

  it('fail 空错误文本同样兜底(一致性)', async () => {
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.fail('')
    const lastCall = mocks.sendReply.mock.calls[mocks.sendReply.mock.calls.length - 1]!
    expect(lastCall[2]).toBeTruthy()
  })
})