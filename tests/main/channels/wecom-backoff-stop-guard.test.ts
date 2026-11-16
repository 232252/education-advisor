// =============================================================
// batch 80 — 企微 ws 退避期 stop 不得让守护永久失效(同 dingtalk)
// scheduleReconnect 退避 await setTimeout(resolve);stop()→clearTimers()
// 清掉 timer → Promise 永不 resolve,reconnecting 永真。再 connect 后
// 断线 scheduleReconnect 因 reconnecting 直接 return,自动重连永久失效。
// 契约: stop 唤醒挂起退避 waiter,释放 reconnecting,再 connect 后守护恢复。
// 注: 真实定时器(本环境假定时器 promise 续体调度异常);forceReconnect(0)
// 确定性进入零延迟退避窗口,stop 落在 setTimeout(0) 回调前的同步间隙。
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

async function flush(rounds = 40): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('WecomWsClient — 退避期 stop 守护恢复', () => {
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

  it('退避期 stop → 再 connect 后断线仍能自动重连', async () => {
    // 首连认证成功
    const p = client.connect()
    await flush()
    sockets[0].replyAuth(0)
    await p
    expect(sockets.length).toBe(1)

    // forceReconnect(0) 进入零延迟退避(reconnecting=true,挂起 setTimeout(0))
    client.forceReconnect('test')
    // 同步间隙 stop: 清掉退避 timer(缺陷下 Promise 永挂 reconnecting 永真)
    client.stop()
    await flush()

    // 重新连接认证成功
    const p2 = client.connect()
    await flush()
    sockets[1].replyAuth(0)
    await p2
    expect(sockets.length).toBe(2)

    // 断线 → 守护应能调度重连(原 reconnecting 永真直接 return)
    sockets[1].emit('close', 1006, Buffer.from(''))
    await flush()
    // 真实等待退避基数 5s + 建连认证
    await sleep(5600)
    await flush()
    if (sockets.length >= 3) sockets[2].replyAuth(0)
    await sleep(200)
    await flush()

    // 守护恢复: 应新建第三个 socket(缺陷下永远停在 2)
    expect(sockets.length).toBeGreaterThanOrEqual(3)
  }, 15000)

  it('正常退避重连仍工作(回归锚)', async () => {
    const p = client.connect()
    await flush()
    sockets[0].replyAuth(0)
    await p
    sockets[0].emit('close', 1006, Buffer.from(''))
    await flush()
    await sleep(5600)
    await flush()
    if (sockets.length >= 2) sockets[1].replyAuth(0)
    await sleep(200)
    await flush()
    expect(sockets.length).toBeGreaterThanOrEqual(2)
  }, 15000)
})