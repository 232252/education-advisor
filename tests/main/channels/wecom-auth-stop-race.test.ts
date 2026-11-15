// =============================================================
// batch 49 — 企微认证等待期 stop/重连竞态
// openOnce 在 waitAuthResult await 之后无条件 this.ws=null → this.ws=ws
// + startHeartbeat: 认证挂起期间 stop() 已清场,旧协程拿到迟到认证
// 响应后复活僵尸连接并启动心跳(泄漏,stop 后仍发 ping)。
// 契约: stop 后迟到的认证响应不得复活连接/启动心跳;正常连接不受影响。
// 注: 用真实定时器 — 假定时器下本环境 promise 续体调度异常(诊断证实),
// 认证响应由测试手动控制,无需假定时器。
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

/** 认证响应手动控制的假连接(send 只记录,不自动回复) */
class ManualAuthWs extends EventEmitter implements WsLike {
  sent: string[] = []
  closed = false
  constructor(public url: string) {
    super()
  }
  send(data: string): void {
    this.sent.push(data)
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
  /** 模拟平台下发认证响应 */
  replyAuth(errcode: number): void {
    const sub = this.sent
      .map((s) => JSON.parse(s) as { cmd?: string; headers?: { req_id?: string } })
      .find((f) => f.cmd === 'aibot_subscribe')
    this.emit(
      'message',
      Buffer.from(JSON.stringify({ headers: { req_id: sub?.headers?.req_id }, errcode })),
    )
  }
}

type Priv = { ws: unknown; heartbeatTimer: unknown }

async function flushMicrotasks(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

describe('WecomWsClient — 认证等待期 stop 竞态', () => {
  let sockets: ManualAuthWs[]
  let client: WecomWsClient
  beforeEach(() => {
    sockets = []
    client = new WecomWsClient({
      botId: 'bot-1',
      secret: 's',
      onMessage: vi.fn(),
      wsFactory: (url) => {
        const ws = new ManualAuthWs(url)
        sockets.push(ws)
        queueMicrotask(() => ws.emit('open'))
        return ws
      },
    })
  })
  afterEach(() => {
    client.stop()
  })

  it('认证响应已处理但续体未执行时 stop,不得复活连接/启动心跳', async () => {
    const connecting = client.connect()
    // 推进到握手完成、订阅帧已发出(认证挂起)
    await flushMicrotasks()
    expect(sockets[0].sent.length).toBeGreaterThan(0)
    // 精确竞态窗口: 认证帧同步处理完毕(resolve 已入微任务队列),
    // 但 openOnce 的 await 续体尚未执行 — stop 恰好落在此间隙。
    sockets[0].replyAuth(0)
    client.stop()
    await connecting
    const priv = client as unknown as Priv
    expect(priv.ws).toBeNull()
    expect(priv.heartbeatTimer).toBeNull()
    // 真实等待: stop 后不得有任何 ping 发出(心跳泄漏探针)
    const sentBefore = sockets[0].sent.length
    await new Promise((r) => setTimeout(r, 150))
    expect(sockets[0].sent.length).toBe(sentBefore)
  })

  it('认证失败响应已处理但续体未执行时 stop,同样不复活', async () => {
    const connecting = client.connect()
    await flushMicrotasks()
    expect(sockets[0].sent.length).toBeGreaterThan(0)
    sockets[0].replyAuth(40001)
    client.stop()
    await connecting.catch(() => {})
    const priv = client as unknown as Priv
    expect(priv.ws).toBeNull()
    expect(priv.heartbeatTimer).toBeNull()
  })

  it('正常连接(无 stop)认证后心跳与状态正常', async () => {
    const statuses: string[] = []
    client.on('status', (s: string) => statuses.push(s))
    const connecting = client.connect()
    await flushMicrotasks()
    expect(sockets[0].sent.length).toBeGreaterThan(0)
    sockets[0].replyAuth(0)
    await connecting
    const priv = client as unknown as Priv
    expect(priv.ws).toBe(sockets[0])
    expect(priv.heartbeatTimer).not.toBeNull()
    expect(statuses).toContain('connected')
  })
})