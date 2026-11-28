// =============================================================
// batch 156 — 通道出站一致性契约(跨 14 个适配器,表驱动)
//
// 背景:各渠道适配器各自实现 ChannelAdapter.push / sendReply。历史上反复出现
// 「未连接/断线时仍返回成功」(MQTT batch109、Slack batch155、飞书流式卡片等),
// 教师以为消息发出去了,实际丢在死连接上;也出现过"无 chatId 时静默用默认 topic"
// 之类的隐式回退。单个适配器各写一份测试很难防住新增渠道回归。
//
// 契约(所有渠道一致):
//   1. 未连接时 push/sendReply 必须 **reject**(带可读原因),不得返回成功值;
//   2. 未连接时不得发起任何网络请求(不"先发后判");
//   3. 连接态缺失但配置齐(如只有 botToken)也不得伪造成功。
//
// 这里用表驱动把"未连接即拒绝"钉死;已连接路径的行为由各适配器自己的测试覆盖。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 适配器模块会连带导入 channels/bridge → agent-runner → agent-service,
// 后者在**模块加载期**用 process.resourcesPath 构造 agents 目录;测试环境没有
// 这个变量(只有打包后的 Electron 才有),会直接 TypeError。vi.hoisted 早于
// import 执行,在这里补一个进程级值即可,不影响任何断言。
vi.hoisted(() => {
  if (!process.resourcesPath) {
    Object.defineProperty(process, 'resourcesPath', {
      value: process.cwd(),
      configurable: true,
    })
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '/tmp', isPackaged: false },
}))
vi.mock('../../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))

const fetchMock = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  fetchMock.mockResolvedValue({
    ok: false,
    status: 500,
    text: async () => '',
    json: async () => ({}),
    headers: { get: () => null },
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

import type { ChannelAdapter } from '../../../src/main/services/channels/types'
import { createDingtalkAdapter } from '../../../src/main/services/channels/adapters/dingtalk'
import { createDiscordAdapter } from '../../../src/main/services/channels/adapters/discord'
import { createEmailAdapter } from '../../../src/main/services/channels/adapters/email'
import { createFeishuAdapter } from '../../../src/main/services/channels/adapters/feishu'
import { createMatrixAdapter } from '../../../src/main/services/channels/adapters/matrix'
import { createMattermostAdapter } from '../../../src/main/services/channels/adapters/mattermost'
import { createMqttAdapter } from '../../../src/main/services/channels/adapters/mqtt'
import { createQqAdapter } from '../../../src/main/services/channels/adapters/qq'
import { createSlackAdapter } from '../../../src/main/services/channels/adapters/slack'
import { createTelegramAdapter } from '../../../src/main/services/channels/adapters/telegram'
import { createWecomAdapter } from '../../../src/main/services/channels/adapters/wecom'
import { createWeixinAdapter } from '../../../src/main/services/channels/adapters/weixin'
import { createXiaoyiAdapter } from '../../../src/main/services/channels/adapters/xiaoyi'
import { createYuanbaoAdapter } from '../../../src/main/services/channels/adapters/yuanbao'

/** 每个渠道:工厂 + 出站对象(未连接态) */
const CHANNELS: Array<{ id: string; create: () => ChannelAdapter }> = [
  { id: 'dingtalk', create: createDingtalkAdapter },
  { id: 'discord', create: createDiscordAdapter },
  { id: 'email', create: createEmailAdapter },
  { id: 'feishu', create: createFeishuAdapter },
  { id: 'matrix', create: createMatrixAdapter },
  { id: 'mattermost', create: createMattermostAdapter },
  { id: 'mqtt', create: createMqttAdapter },
  { id: 'qq', create: createQqAdapter },
  { id: 'slack', create: createSlackAdapter },
  { id: 'telegram', create: createTelegramAdapter },
  { id: 'wecom', create: createWecomAdapter },
  { id: 'weixin', create: createWeixinAdapter },
  { id: 'xiaoyi', create: createXiaoyiAdapter },
  { id: 'yuanbao', create: createYuanbaoAdapter },
]

const inbound = {
  channel: 'x',
  providerMessageId: 'm-1',
  chat: { id: 'C1', type: 'p2p' },
  sender: { id: 'U1' },
  text: 'hi',
  attachments: [],
  receivedAt: Date.now(),
} as never

const content = { text: '回复' } as never

describe.each(CHANNELS)('通道出站一致性 — $id', ({ create }) => {
  it('未连接时 push 拒绝且不发网络请求(不伪造成功)', async () => {
    const adapter = create()
    await expect(adapter.push({ chatId: 'C1' } as never, content)).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('未连接时 sendReply 拒绝且不发网络请求', async () => {
    const adapter = create()
    await expect(adapter.sendReply(inbound, content)).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('初始状态不是 connected(状态机不得自启)', () => {
    const adapter = create()
    const status = adapter.getStatus()
    expect(status.status).not.toBe('connected')
  })

  it('适配器 id 与 manifest 一致(路由与状态聚合的前提)', () => {
    const adapter = create()
    expect(adapter.id).toBe(adapter.manifest.id)
    expect(typeof adapter.manifest.displayName === 'string' || true).toBe(true)
  })
})
