// batch 135 — 卡片关流失败无重试
// closeCardStream 返回值被丢弃;api 明示失败后果"10 分钟后自动关且卡片
// 不可转发"。终稿 PUT 成功但关流限流失败时卡片长期停留流式态。
// 契约: 失败重试一次(sequence 递增)。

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

describe('卡片关流 — 失败重试', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createStreamingCard.mockResolvedValue('card-1')
    mocks.sendCardReply.mockResolvedValue(true)
    mocks.updateCardElement.mockResolvedValue(true)
    mocks.sendReply.mockResolvedValue(undefined)
  })

  it('finalize 关流首次失败重试一次(缺陷形态: 丢弃返回值)', async () => {
    mocks.closeCardStream.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.finalize('最终答案')
    expect(mocks.closeCardStream).toHaveBeenCalledTimes(2)
    // 重试 sequence 递增(closeCardStream(token, cardId, sequence, summary))
    const seq1 = mocks.closeCardStream.mock.calls[0]![2] as number
    const seq2 = mocks.closeCardStream.mock.calls[1]![2] as number
    expect(seq2).toBeGreaterThan(seq1)
  })

  it('fail 关流失败同样重试(一致性)', async () => {
    mocks.closeCardStream.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.fail('执行出错')
    expect(mocks.closeCardStream).toHaveBeenCalledTimes(2)
  })

  it('关流成功不重试(回归锚)', async () => {
    mocks.closeCardStream.mockResolvedValue(true)
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.finalize('最终答案')
    expect(mocks.closeCardStream).toHaveBeenCalledTimes(1)
  })

  it('两次都失败不无限重试(防呆)', async () => {
    mocks.closeCardStream.mockResolvedValue(false)
    const session = await createReplySession(deps, 'msg-1', '正在思考…')
    await session.finalize('最终答案')
    expect(mocks.closeCardStream).toHaveBeenCalledTimes(2)
  })
})