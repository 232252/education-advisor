// =============================================================
// batch 96 — 企微主动推送断线假成功(cron 提醒静默丢失)
// sendProactive 只查 client 非空;重连期 ws=null 时 ws-client.sendJson
// this.ws?.send 静默 no-op → push 恒返回 {} 假成功。
// 契约: 底层 WS 未连接时 sendProactive 抛错(与"企微未连接"同口径)。
// =============================================================

import { fileTmpDir } from '../helpers/temp-dir'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ runAgentStreaming: vi.fn() }))

vi.mock('electron', () => ({
  app: { getPath: vi.fn((n: string) => join(fileTmpDir(), 'wecom-proactive', n)), isPackaged: false },
  powerMonitor: new EventEmitter(),
  BrowserWindow: class {},
}))
vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
vi.mock('../../../src/main/services/channels/bridge/agent-runner', () => ({
  runAgentStreaming: mocks.runAgentStreaming,
  runAgentAndCollect: vi.fn(),
}))
vi.mock('../../../src/main/services/channels/bridge/command-context', () => ({
  createCommandContext: () => ({}),
}))

import { wecomBotService } from '../../../src/main/services/channels/adapters/wecom/connection'
import type { WsLike } from '../../../src/main/services/channels/adapters/dingtalk/stream-client'

class FakeWs extends EventEmitter implements WsLike {
  sent: string[] = []
  constructor(public url: string) {
    super()
  }
  send(data: string): void {
    this.sent.push(data)
    const frame = JSON.parse(data) as { cmd?: string; headers?: { req_id?: string } }
    if (frame.cmd === 'aibot_subscribe' || frame.cmd === 'ping') {
      queueMicrotask(() =>
        this.emit(
          'message',
          Buffer.from(JSON.stringify({ headers: { req_id: frame.headers?.req_id }, errcode: 0 })),
        ),
      )
    }
  }
  ping(): void {}
  close(): void {}
  off(event: string, fn: (...args: unknown[]) => void): this {
    return super.off(event, fn as never)
  }
  removeAllListeners(event?: string): this {
    return super.removeAllListeners(event)
  }
}

type Priv = {
  client: { ws: unknown; teardown: () => void } | null
}

describe('企微 sendProactive — 断线守卫', () => {
  let sockets: FakeWs[]
  beforeEach(() => {
    sockets = []
    mocks.runAgentStreaming.mockReset()
  })
  afterEach(async () => {
    await wecomBotService.stop({ userInitiated: false }).catch(() => {})
  })

  async function startEngine(): Promise<void> {
    await wecomBotService.start('bot-1', 'ws-secret', null, {
      wsFactory: (url) => {
        const ws = new FakeWs(url)
        sockets.push(ws)
        queueMicrotask(() => ws.emit('open'))
        return ws
      },
    })
  }

  it('已连接时正常发送(回归锚)', async () => {
    await startEngine()
    expect(() => wecomBotService.sendProactive('chat-1', '提醒')).not.toThrow()
    expect(sockets[0].sent.some((s) => s.includes('aibot_send_msg'))).toBe(true)
  })

  it('重连期(ws 已断)推送须抛错而非静默 no-op', async () => {
    await startEngine()
    const priv = wecomBotService as unknown as Priv
    // 模拟运行期断线进入重连: teardown 清 ws(client 仍在)
    priv.client?.teardown()
    expect(priv.client?.ws).toBeNull()
    expect(() => wecomBotService.sendProactive('chat-1', '提醒')).toThrow(/连接/)
  })

  it('未 start 时抛错(回归锚)', () => {
    expect(() => wecomBotService.sendProactive('chat-1', '提醒')).toThrow(/未连接/)
  })
})