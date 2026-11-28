// =============================================================
// batch 156 — 飞书适配器 sendReply 未连接必须抛错(不得假成功)
//
// 缺陷:适配器把可能为 null 的 sdkClient 交给 reply.sendReply(),后者在
// "client 缺失"时只 warn 后 return,适配器随即返回 {} —— 调用方(渠道队列、
// agent 的"发消息给某渠道"工具)以为已送达,消息实际丢失。push 同位置一直
// 抛 '飞书未连接',两条出站路径口径不一致(跨渠道一致性契约见
// outbound-contract-all-adapters.test.ts)。
// =============================================================

import { fileTmpDir } from '../helpers/temp-dir'
import { describe, expect, it, vi } from 'vitest'

// 飞书适配器连带导入 channels/bridge → agent-service,后者在模块加载期用
// process.resourcesPath 构造目录(测试环境无此值)。vi.hoisted 早于 import 执行。
vi.hoisted(() => {
  if (!process.resourcesPath) {
    Object.defineProperty(process, 'resourcesPath', { value: process.cwd(), configurable: true })
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => fileTmpDir(), isPackaged: false },
}))
vi.mock('../../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))

const mocks = vi.hoisted(() => ({ getSdkClient: vi.fn() }))
vi.mock('../../../src/main/services/channels/adapters/feishu/connection', async (importOriginal) => {
  const mod = await importOriginal<
    typeof import('../../../src/main/services/channels/adapters/feishu/connection')
  >()
  return {
    ...mod,
    feishuBotService: { ...mod.feishuBotService, getSdkClient: mocks.getSdkClient },
  }
})

import { createFeishuAdapter } from '../../../src/main/services/channels/adapters/feishu'

const inbound = {
  channel: 'feishu',
  providerMessageId: 'om-1',
  chat: { id: 'oc-1', type: 'p2p' },
  sender: { id: 'u1' },
  text: 'hi',
  attachments: [],
  receivedAt: Date.now(),
} as never

describe('飞书适配器 sendReply — 未连接', () => {
  it('client 为 null:抛"飞书未连接",而不是返回 {} 假成功', async () => {
    mocks.getSdkClient.mockReturnValue(null)
    const adapter = createFeishuAdapter()
    await expect(adapter.sendReply(inbound, { text: '回复' } as never)).rejects.toThrow('飞书未连接')
  })

  it('push 与 sendReply 未连接文案同源(两条出站路径口径一致)', async () => {
    mocks.getSdkClient.mockReturnValue(null)
    const adapter = createFeishuAdapter()
    const pushErr = await adapter.push({ chatId: 'oc-1' } as never, { text: 'x' } as never).catch(
      (e: Error) => e,
    )
    const replyErr = await adapter
      .sendReply(inbound, { text: 'x' } as never)
      .catch((e: Error) => e)
    expect(String(pushErr)).toContain('飞书未连接')
    expect(String(replyErr)).toContain('飞书未连接')
  })
})
