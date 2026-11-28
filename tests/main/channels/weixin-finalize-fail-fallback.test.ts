// =============================================================
// batch 107 — 微信终稿发送失败静默丢失
// finalize 先置 finished=true 再 await sendText: 发送失败后
// pipeline 兜底 session.fail 被 finished 挡掉,用户无回复也无报错。
// 契约: finalize 发送失败不闩死,fail 仍能发错误提示;成功仍闩死防重复。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

// 回复会话经 weixin/outbound → _shared/outbound-media 连带引入路径守卫与日志
// (batch198 起),两者在模块加载期需要 electron;与其它渠道测试一致地给出桩。
vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '/tmp', isPackaged: false },
}))
vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { createWeixinReplySession } from '../../../src/main/services/channels/adapters/weixin/reply-session'

const delivery = { toUserId: 'u1', contextToken: 'ctx' } as never

function makeClient(sendImpl: () => Promise<void>) {
  return { sendText: vi.fn(sendImpl) } as never
}

describe('weixin reply-session — finalize 失败兜底', () => {
  it('finalize 发送失败后 fail 仍发错误提示(缺陷形态: finished 闩死静默丢)', async () => {
    const client = makeClient(async () => {
      throw new Error('network down')
    })
    const session = createWeixinReplySession(client, delivery)
    await expect(session.finalize('最终回复')).rejects.toThrow('network down')
    // 兜底错误提示必须能发出
    await session.fail('处理失败,请稍后重试')
    const send = (client as unknown as { sendText: ReturnType<typeof vi.fn> }).sendText
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][1]).toContain('处理失败')
  })

  it('finalize 成功后 fail 不重复发送(回归锚)', async () => {
    const client = makeClient(async () => undefined)
    const session = createWeixinReplySession(client, delivery)
    await session.finalize('最终回复')
    await session.fail('不应发出')
    const send = (client as unknown as { sendText: ReturnType<typeof vi.fn> }).sendText
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('finalize 成功后二次 finalize 不重复发送(回归锚)', async () => {
    const client = makeClient(async () => undefined)
    const session = createWeixinReplySession(client, delivery)
    await session.finalize('最终回复')
    await session.finalize('重复终稿')
    const send = (client as unknown as { sendText: ReturnType<typeof vi.fn> }).sendText
    expect(send).toHaveBeenCalledTimes(1)
  })
})
