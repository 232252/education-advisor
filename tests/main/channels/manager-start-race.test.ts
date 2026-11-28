// =============================================================
// batch 177 — ChannelManager.start/stop 的连接在途竞态
//
// 缺陷:
//   1. start() 没有在途保护:双击"连接"或渲染层重试 + 自动启动同时到达,
//      adapter.connect 被调用两次 —— 各渠道虽然大多自带 generation/stopRequested,
//      但 15 个适配器各写各的,只要有一个漏写就是双长连接(重复收消息/重复回复);
//   2. stop() 不等在途 connect:用户点"连接"立刻点"断开"时,disconnect 先跑、
//      connect 后成功 → 界面显示"已断开",实际长连接还活着(消息继续进)。
//
// 契约(Manager 层统一,覆盖全部渠道):
//   - 同一渠道在途连接期间再次 start → 明确拒绝;
//   - stop 必须先等在途 start 落定,再 disconnect(用户的断开意图最终生效);
//   - 连接失败不得留下"永远在连接中"的残影。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChannelManifest } from '@shared/types'

const mocks = vi.hoisted(() => {
  if (!process.resourcesPath) {
    Object.defineProperty(process, 'resourcesPath', {
      value: require('node:path').join(require('node:os').tmpdir(), 'fake-resources'),
      configurable: true,
    })
  }
  return {
    settings: {
      channels: { demo: { enabled: true, token: 'demo-token-value', mode: 'ws' } },
    } as Record<string, unknown>,
    secrets: { 'demo-token': 'secret-value' } as Record<string, string>,
  }
})

vi.mock('electron', () => ({ app: { getPath: vi.fn(() => ''), isPackaged: false } }))
vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
vi.mock('../../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => mocks.settings },
}))
vi.mock('../../../src/main/services/keystore-service', () => ({
  keystoreService: {
    getSecret: (key: string) => mocks.secrets[key] ?? null,
    setSecret: vi.fn(),
    deleteSecret: vi.fn(),
  },
}))

import { channelManager } from '../../../src/main/services/channels/manager'
import type { ChannelAdapter, ChannelRuntimeContext } from '../../../src/main/services/channels/types'

const DEMO_MANIFEST: ChannelManifest = {
  id: 'demo',
  label: '演示渠道',
  description: 'start race',
  icon: 'demo',
  capabilities: {
    receivesVia: 'ws',
    streamingKind: 'none',
    canSendCard: false,
    maxTextLength: null,
    replyWindowMs: null,
    streamWindowMs: null,
    pushPolicy: 'free',
    receivesFiles: false,
  },
  configSchema: [
    { name: 'mode', label: '模式', type: 'string', required: true },
    { name: 'token', label: 'Token', type: 'secret', required: true },
  ],
}

function deferred() {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

class SlowConnectAdapter implements ChannelAdapter {
  readonly id = 'demo'
  readonly manifest = DEMO_MANIFEST
  connectCalls = 0
  disconnectCalls = 0
  /** disconnect 被调用的时刻 connect 是否已完成 */
  disconnectAfterConnectResolved = false
  connectGate = deferred()
  connectShouldFail = false

  validateConfig = vi.fn(async () => ({ ok: true } as const))
  async connect(_ctx: ChannelRuntimeContext) {
    this.connectCalls++
    await this.connectGate.promise
    if (this.connectShouldFail) throw new Error('connect failed')
  }
  async disconnect() {
    this.disconnectCalls++
  }
  getStatus() {
    return { status: 'disabled' as const }
  }
  getStats() {
    return { processingCount: 0, pendingCount: 0 }
  }
  async sendReply() {
    return {}
  }
  async push() {
    return {}
  }
}

let adapter: SlowConnectAdapter

beforeEach(() => {
  vi.clearAllMocks()
  adapter = new SlowConnectAdapter()
  channelManager.register(() => adapter)
})

describe('ChannelManager.start — 在途保护', () => {
  it('连接进行中再次 start:明确拒绝,connect 只调用一次', async () => {
    const first = channelManager.start('demo')
    await expect(channelManager.start('demo')).rejects.toThrow('正在连接中')
    adapter.connectGate.resolve()
    await first
    expect(adapter.connectCalls).toBe(1)
  })

  it('连接失败不留残影:失败后可以重新连接', async () => {
    adapter.connectShouldFail = true
    const first = channelManager.start('demo')
    adapter.connectGate.resolve()
    await expect(first).rejects.toThrow('connect failed')

    // 第二次不再被"正在连接中"拒绝
    adapter.connectShouldFail = false
    adapter.connectGate = deferred()
    const second = channelManager.start('demo')
    adapter.connectGate.resolve()
    await second
    expect(adapter.connectCalls).toBe(2)
  })
})

describe('ChannelManager.stop — 断开意图最终生效', () => {
  it('连接在途时 stop:等 connect 落定后才 disconnect', async () => {
    const starting = channelManager.start('demo')
    const stopping = channelManager.stop('demo')

    // connect 还没落定,此时不得 disconnect(否则界面已断开、长连接后到)
    await Promise.resolve()
    expect(adapter.disconnectCalls).toBe(0)

    adapter.connectGate.resolve()
    await starting
    await stopping
    expect(adapter.disconnectCalls).toBe(1)
  })

  it('连接失败时 stop 仍能完成断开(不因 start 拒绝而卡住)', async () => {
    adapter.connectShouldFail = true
    const starting = channelManager.start('demo').catch(() => 'failed')
    const stopping = channelManager.stop('demo')
    adapter.connectGate.resolve()
    expect(await starting).toBe('failed')
    await stopping
    expect(adapter.disconnectCalls).toBe(1)
  })
})
