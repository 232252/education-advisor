// batch 130 — 飞书卡片会话 fail('') 无兜底(batch129 只修了降级路径)
// 卡片路径 fail 直接用 errorText,空串 PUT 空内容被拒 → sendReply('')
// 同样被拒,用户永远停在占位卡。降级路径已有 || '(执行出错)'。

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

describe('卡片会话 fail — 空文本兜底', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createStreamingCard.mockResolvedValue('card-1') // 卡片路径
    mocks.sendCardReply.mockResolvedValue(true)
    mocks.updateCardElement.mockResolvedValue(true)
    mocks.closeCardStream.mockResolvedValue(true)
    mocks.sendReply.mockResolvedValue(undefined)
  })

  it('fail 空串 PUT 非空文案(缺陷形态: 空内容被拒)', async () => {
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.fail('')
    const putText = mocks.updateCardElement.mock.calls[0]![2] as string
    expect(putText.length).toBeGreaterThan(0)
  })

  it('PUT 失败兜底纯文本也非空(一致性)', async () => {
    mocks.updateCardElement.mockResolvedValue(false)
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.fail('')
    const replyText = mocks.sendReply.mock.calls[0]![2] as string
    expect(replyText.length).toBeGreaterThan(0)
  })

  it('非空错误文本原样(回归锚)', async () => {
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.fail('执行出错: 429')
    expect(mocks.updateCardElement.mock.calls[0]![2]).toBe('执行出错: 429')
  })
})