// =============================================================
// batch 30 — 企微 stop 须清理预取附件缓存
// pendingAttachments 在 stop/start 均不清:队列满丢弃或 stop 时在途
// 预取随后写入孤儿条目,跨会话无界累积。
// 契约: stop 清空 pendingAttachments(与 deliveries.clear 同口径)。
// =============================================================

import { fileTmpDir } from '../helpers/temp-dir'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ runAgentStreaming: vi.fn() }))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => `${fileTmpDir()}\\ea-wecom-pending-test`), isPackaged: false },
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
  createCommandContext: vi.fn(() => ({}) as unknown as Record<string, unknown>),
}))
vi.mock('../../../src/main/services/channels/runtime/attachment-store', () => ({
  writeAttachmentBytes: vi.fn(async () => ({ ok: true, saved: { name: 'f', path: 'p', bytes: 1 } })),
  cleanExpiredFiles: vi.fn(async () => {}),
  formatBytes: (n: number) => `${n}B`,
}))

import { wecomBotService } from '../../../src/main/services/channels/adapters/wecom/connection'
import type { WsLike } from '../../../src/main/services/channels/adapters/dingtalk/stream-client'

class FakeWs extends EventEmitter implements WsLike {
  constructor(public url: string) {
    super()
  }
  send(data: string): void {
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

describe('WecomBotService — stop 清理预取附件', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.runAgentStreaming.mockReset()
    mocks.runAgentStreaming.mockImplementation(() => new Promise(() => {}))
  })
  afterEach(async () => {
    await wecomBotService.stop({ userInitiated: false }).catch(() => {})
    vi.useRealTimers()
  })

  it('stop 清空 pendingAttachments(孤儿条目不跨会话累积)', async () => {
    await wecomBotService.start('bot-1', 'ws-secret', null, {
      wsFactory: (url) => {
        const ws = new FakeWs(url)
        queueMicrotask(() => ws.emit('open'))
        return ws
      },
    })
    const svc = wecomBotService as unknown as {
      pendingAttachments: Map<string, unknown>
    }
    // 模拟预取写入(收帧下载解密后的落盘结果)
    svc.pendingAttachments.set('msg-1:url-1', { name: 'a', path: 'p', bytes: 1 })
    svc.pendingAttachments.set('msg-2:url-2', { name: 'b', path: 'q', bytes: 2 })
    expect(svc.pendingAttachments.size).toBe(2)

    await wecomBotService.stop({ userInitiated: false })
    expect(svc.pendingAttachments.size).toBe(0)
  })
})