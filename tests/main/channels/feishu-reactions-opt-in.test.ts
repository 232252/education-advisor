// =============================================================
// batch 202 — 飞书「表情提示」(Typing / DONE)改为按需开启
//
// 背景(合并自 feat/connection-center-more-channels):分支给飞书加了「收到消息
// 加 Typing 表情、回复完成加 DONE 表情」,且**默认开启** ——
//   - 每条入站消息多两次 API 调用,应用没有表情权限时每次都失败(只记 debug 日志);
//   - Typing 表情不会被移除,教师发出的每条消息最后都挂着两个表情;
//   - 飞书本就有「秒回占位卡片 + 流式卡片」,表情是重复提示。
// 合并原则是新行为默认关闭或与原先一致,所以改成显式开启(typingReaction)。
//
// 契约:
//   - 未开启(默认):入站与回复收尾都不调用表情接口;
//   - 开启后:入站加 Typing,文本降级会话与卡片会话收尾加 DONE(原分支行为);
//   - manifest 字段为布尔、默认 false;默认设置为 false。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '/tmp', isPackaged: false },
  powerMonitor: { on: vi.fn(), removeListener: vi.fn() },
}))
vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
const reactionMock = vi.hoisted(() => vi.fn())
vi.mock('../../../src/main/services/channels/adapters/feishu/reactions', () => ({
  addMessageReaction: reactionMock,
}))

import { createMessageReceiveHandler } from '../../../src/main/services/channels/adapters/feishu/event-handler'
import { feishuManifest } from '../../../src/main/services/channels/adapters/feishu/manifest'
import { createReplySession } from '../../../src/main/services/channels/adapters/feishu/reply-session'
import defaultSettings from '../../../config/default-settings.json'

const p2pEvent = (messageId: string) => ({
  sender: { sender_id: { open_id: 'ou_teacher' } },
  message: {
    message_id: messageId,
    chat_id: `oc_${messageId}`,
    chat_type: 'p2p',
    message_type: 'text',
    content: JSON.stringify({ text: '你好' }),
  },
})

/** 队列一律接收;SDK client 缺失 → 文本降级会话 */
function makeDeps(extra: Record<string, unknown> = {}) {
  const submit = vi.fn(() => true)
  return {
    deps: {
      dedup: { has: () => false, remember: vi.fn(), forget: vi.fn() },
      messageQueue: { submit, pendingCount: 0 },
      getSdkClient: () => null,
      getAccessToken: async () => null,
      ...extra,
    },
    submit,
  }
}

describe('飞书表情提示 — 默认不开启', () => {
  it('入站: 未开启时不调用表情接口;开启后加 Typing', () => {
    reactionMock.mockClear()
    const a = makeDeps()
    createMessageReceiveHandler(a.deps as never)(p2pEvent('om_1') as never)
    expect(a.submit).toHaveBeenCalledTimes(1)
    expect(reactionMock).not.toHaveBeenCalled()

    const b = makeDeps({ typingReaction: true })
    createMessageReceiveHandler(b.deps as never)(p2pEvent('om_2') as never)
    expect(reactionMock).toHaveBeenCalledTimes(1)
    expect(reactionMock.mock.calls[0]?.slice(1, 3)).toEqual(['om_2', 'Typing'])
  })

  it('ACL 拒绝的消息不加表情', () => {
    reactionMock.mockClear()
    const { deps } = makeDeps({
      typingReaction: true,
      acl: { dm: 'deny', group: 'deny', allowFrom: [] },
    })
    createMessageReceiveHandler(deps as never)(p2pEvent('om_3') as never)
    expect(reactionMock).not.toHaveBeenCalled()
  })

  it('回复收尾: 未开启时文本降级会话不加 DONE;开启后加', async () => {
    reactionMock.mockClear()
    const sdkClient = { im: { message: { reply: vi.fn(async () => ({ code: 0 })) } } }
    const off = await createReplySession(
      { getSdkClient: () => sdkClient as never, getAccessToken: async () => null },
      'om_4',
      '正在思考…',
    )
    await off.finalize('终稿')
    expect(reactionMock).not.toHaveBeenCalled()

    const on = await createReplySession(
      {
        getSdkClient: () => sdkClient as never,
        getAccessToken: async () => null,
        typingReaction: true,
      },
      'om_5',
      '正在思考…',
    )
    await on.finalize('终稿')
    expect(reactionMock).toHaveBeenCalledTimes(1)
    expect(reactionMock.mock.calls[0]?.slice(1, 3)).toEqual(['om_5', 'DONE'])
  })
})

describe('配置声明', () => {
  it('manifest: typingReaction 为布尔开关,默认关闭,说明需要应用具备表情权限', () => {
    const field = feishuManifest.configSchema.find((f) => f.name === 'typingReaction')
    expect(field?.type).toBe('boolean')
    expect(field?.default).toBe(false)
    expect(field?.description).toMatch(/权限/)
  })

  it('默认设置里为关闭', () => {
    const feishu = (defaultSettings as { channels?: { feishu?: Record<string, unknown> } })
      .channels?.feishu
    expect(feishu?.typingReaction).toBe(false)
  })
})
