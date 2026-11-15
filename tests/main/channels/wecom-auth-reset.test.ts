// =============================================================
// batch 31 — 企微认证失败计数须在成功后清零
// authFailures 只增不清零(注释称"连续失败"实为累计):2 次失败后
// 成功连接,日后再失败 1 次即达上限(3) gaveUp 永久停连。
// 契约: 认证成功清零计数,"失败→成功→失败"不提前放弃。
// =============================================================

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import type { WsLike } from '../../../src/main/services/channels/adapters/dingtalk/stream-client'
import { WecomWsClient } from '../../../src/main/services/channels/adapters/wecom/ws-client'

class FakeWs extends EventEmitter implements WsLike {
  sent: string[] = []
  closed = false
  authErrcode = 0
  constructor(public url: string) {
    super()
  }
  send(data: string): void {
    this.sent.push(data)
    const frame = JSON.parse(data) as { cmd?: string; headers?: { req_id?: string } }
    if (frame.cmd === 'aibot_subscribe' || frame.cmd === 'ping') {
      const errcode = frame.cmd === 'aibot_subscribe' ? this.authErrcode : 0
      queueMicrotask(() =>
        this.emit(
          'message',
          Buffer.from(JSON.stringify({ headers: { req_id: frame.headers?.req_id }, errcode })),
        ),
      )
    }
  }
  ping(): void {}
  close(): void {
    this.closed = true
    this.emit('close', 1000, Buffer.from('client-close'))
  }
  off(event: string, fn: (...args: unknown[]) => void): this {
    return super.off(event, fn as never)
  }
  removeAllListeners(event?: string): this {
    return super.removeAllListeners(event)
  }
}

describe('WecomWsClient — 认证失败计数成功清零', () => {
  let sockets: FakeWs[]
  let client: WecomWsClient
  beforeEach(() => {
    vi.useFakeTimers()
    sockets = []
    client = new WecomWsClient({
      botId: 'bot-1',
      secret: 's',
      onMessage: vi.fn(),
      wsFactory: (url) => {
        const ws = new FakeWs(url)
        sockets.push(ws)
        queueMicrotask(() => ws.emit('open'))
        return ws
      },
    })
  })
  afterEach(() => {
    client.stop()
    vi.useRealTimers()
  })

  it('失败→成功→失败: 成功清零计数,不因累计提前放弃', async () => {
    const priv = client as unknown as { authFailures: number; gaveUp: boolean }
    // 模拟历史 2 次认证失败(累计)
    priv.authFailures = 2
    // 一次成功连接
    await client.connect()
    // 成功后计数必须清零(原只增不清)
    expect(priv.authFailures).toBe(0)
    expect(priv.gaveUp).toBe(false)
  })
})