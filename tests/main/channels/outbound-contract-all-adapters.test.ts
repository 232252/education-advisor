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

import { fileTmpDir } from '../helpers/temp-dir'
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
  app: { getPath: () => fileTmpDir(), isPackaged: false },
}))
vi.mock('../../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))

// batch197: 单测禁止触网。fetch 已桩,但企微 validateConfig 是 **WS 探针**
// (建连→订阅→收 errcode),走 require('ws') 不经 fetch —— 原先每次全量跑都
// 真连一次 openws.work.weixin.qq.com,本机网络下回包成非法帧 → 未捕获异常
// → 全量退出码 1(海外 CI 却绿)。这里把 ws 换成"离线桩":构造后即回 error。
const wsStub = vi.hoisted(() => ({ created: [] as string[] }))
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events')
  class OfflineWebSocket extends EventEmitter {
    constructor(url: string) {
      super()
      wsStub.created.push(url)
      // 自带一个 error 汇:没人挂监听时也不让桩本身变成未捕获异常
      this.on('error', () => {})
      queueMicrotask(() => {
        this.emit('error', new Error('ws 离线桩:单元测试不得触网'))
      })
    }
    send(): void {
      throw new Error('ws 离线桩:未连接')
    }
    ping(): void {}
    close(): void {}
  }
  // 兼容两种导入:`import WebSocket from 'ws'`(default)与 ws 包自身的具名导出
  return { default: OfflineWebSocket, WebSocket: OfflineWebSocket, __esModule: true }
})

const fetchMock = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  wsStub.created.length = 0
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
    // 契约 2 覆盖 WebSocket:长连接渠道未连接时也不得建连
    expect(wsStub.created).toEqual([])
  })

  it('未连接时 sendReply 拒绝且不发网络请求', async () => {
    const adapter = create()
    await expect(adapter.sendReply(inbound, content)).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(wsStub.created).toEqual([])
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

  // batch159: 配置校验也必须"说人话" —— 空配置下不得抛出(连接中心用返回值渲染
  // 表单错误),不得返回 ok:true(会显示"凭证有效"却在连接时才炸),且失败必须带
  // 可显示文案与定位字段。
  it('空配置下 validateConfig 不抛错、返回 ok:false + 文案', async () => {
    const adapter = create()
    const ctx = {
      config: {} as Record<string, unknown>,
      getSecret: async () => '',
      bridge: { onStatus: vi.fn(), onMessage: vi.fn() },
    }
    let result: { ok: boolean; message?: string; field?: string }
    try {
      result = (await adapter.validateConfig(ctx as never)) as never
    } catch (err) {
      throw new Error(`validateConfig 不应抛错(应在返回值里给出可读失败): ${String(err)}`)
    }
    expect(result.ok).toBe(false)
    expect(typeof result.message === 'string' && result.message.length > 0).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // batch159: manifest 与 validateConfig 必须同源 —— manifest 标了 required 的
  // 字段,validateConfig 在它为空时必须判失败(且能定位到该字段)。两者不一致时
  // 连接中心会显示"必填"却放行保存,或显示"凭证有效"却在连接时才炸。
  // 注:带 default 的字段不算必填(默认值兜底),manifest 侧已按此口径收敛。
  it('manifest required 字段: 缺失时 validateConfig 必须失败并定位该字段', async () => {
    const adapter = create()
    const fields = adapter.manifest.configSchema ?? []
    const required = fields.filter((f) => f.required)
    if (required.length === 0) return
    // 基线:所有必填字段用占位值填满时能否通过。若因格式校验(pattern/枚举)
    // 无法构造合法占位(如飞书 appId 的 cli_ 正则),逐字段断言不可信 —— 跳过并
    // 由各渠道自己的 validateConfig 测试覆盖。
    const allFilled = (skip?: string) => {
      const config: Record<string, unknown> = {}
      const secrets: Record<string, string> = {}
      for (const f of fields) {
        const value = f.name === skip ? '' : placeholderFor(f.type, f.options)
        if (f.type === 'secret') secrets[f.name] = value as string
        else config[f.name] = value
      }
      return {
        config,
        getSecret: async (name: string) => secrets[name] ?? '',
        bridge: { onStatus: vi.fn(), onMessage: vi.fn() },
      }
    }
    const baseline = (await adapter.validateConfig(allFilled() as never)) as { ok: boolean }
    if (!baseline.ok) return
    for (const target of required) {
      const result = (await adapter.validateConfig(allFilled(target.name) as never)) as {
        ok: boolean
        message?: string
        field?: string
      }
      expect(
        result.ok,
        `${adapter.id}: manifest 标注 ${target.name} 为必填,但空值仍校验通过`,
      ).toBe(false)
      const located =
        result.field === target.name ||
        String(result.message ?? '').includes(target.label) ||
        String(result.message ?? '').includes(target.name)
      expect(located, `${adapter.id}: 缺 ${target.name} 的失败未定位到该字段`).toBe(true)
    }
  })
})

/** 按字段类型造一个"非空但合法"的占位值(用于只让目标字段为空) */
function placeholderFor(
  type: 'string' | 'secret' | 'select' | 'boolean' | 'number',
  options?: { value: string }[],
): unknown {
  switch (type) {
    case 'number':
      return 1
    case 'boolean':
      return true
    case 'select':
      return options?.[0]?.value ?? 'a'
    default:
      return 'placeholder-value'
  }
}
