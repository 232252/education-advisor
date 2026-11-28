// =============================================================
// batch 197 — 三个长连接客户端的**真实收尾路径**:收尾后 socket 上打 error 不抛
//
// 背景:企微 ws-client / 钉钉 stream-client / QQ gateway 的 stop、teardown、
// 认证失败、代数失配等路径都「removeAllListeners('error') 再 close()」。
// 关闭握手期的 error 没有监听器 → uncaughtException(见 ws-teardown.test.ts)。
// 这里用各客户端自己的假 socket 走真实代码路径,断言收尾后:
//   1. socket 上恰有一个 error 监听(no-op 汇),emit('error') 不抛;
//   2. socket 已被关闭;
//   3. 正常连接路径不受影响(回归锚)。
// =============================================================

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { DingtalkStreamClient } from '../../../src/main/services/channels/adapters/dingtalk/stream-client'
import { QqGatewayClient } from '../../../src/main/services/channels/adapters/qq/gateway'
import {
  AUTH_TIMEOUT_MS,
  HEARTBEAT_INTERVAL_MS,
} from '../../../src/main/services/channels/adapters/wecom/constants'
import { WecomWsClient } from '../../../src/main/services/channels/adapters/wecom/ws-client'

/**
 * 假 WebSocket:记录上行帧/关闭参数,可手动注入事件。
 * 刻意**不**覆写 removeAllListeners —— 旧测试的假 socket 把无参调用写成
 * `super.removeAllListeners(event)`(显式 undefined),Node 26 下不清监听器,
 * 会让「无参清理后 error 汇数为 0」的缺陷在假 socket 上假绿。
 */
class FakeWs extends EventEmitter {
  sent: string[] = []
  closedWith: unknown[] | null = null
  /** 认证应答 errcode(0 = 成功) */
  authErrcode = 0
  /** 收到订阅帧后是否自动应答 */
  autoAnswer = true
  constructor(public url: string) {
    super()
  }
  send(data: string): void {
    this.sent.push(data)
    if (!this.autoAnswer) return
    const frame = JSON.parse(data) as { cmd?: string; headers?: { req_id?: string } }
    if (frame.cmd === 'aibot_subscribe' || frame.cmd === 'ping') {
      const errcode = frame.cmd === 'aibot_subscribe' ? this.authErrcode : 0
      queueMicrotask(() => {
        this.emit(
          'message',
          Buffer.from(JSON.stringify({ headers: { req_id: frame.headers?.req_id }, errcode })),
        )
      })
    }
  }
  ping(): void {}
  close(...args: unknown[]): void {
    this.closedWith = args
  }
}

/** 收尾契约:已关闭 + 恰一个 error 汇 + 打 error 不抛 */
function expectSilenced(ws: FakeWs): void {
  expect(ws.closedWith, 'socket 应被关闭').not.toBeNull()
  expect(ws.listenerCount('error'), '收尾后应恰有一个 no-op error 汇').toBe(1)
  expect(() => ws.emit('error', new Error('late frame after close'))).not.toThrow()
}

describe('WecomWsClient — 收尾后不留无 error 监听的窗口', () => {
  let sockets: FakeWs[]
  let autoOpen: boolean
  let client: WecomWsClient

  beforeEach(() => {
    vi.useFakeTimers()
    sockets = []
    autoOpen = true
    client = new WecomWsClient({
      botId: 'bot-1',
      secret: 'secret',
      onMessage: vi.fn(),
      wsFactory: (url) => {
        const ws = new FakeWs(url)
        sockets.push(ws)
        if (autoOpen) queueMicrotask(() => ws.emit('open'))
        return ws
      },
    })
  })
  afterEach(() => {
    client.stop()
    vi.useRealTimers()
  })

  it('stop(): 主动停止后 socket 已静默(回归锚:正常连接路径不变)', async () => {
    await client.connect()
    expect(client.isConnected()).toBe(true)
    client.stop()
    expect(client.isConnected()).toBe(false)
    expectSilenced(sockets[0]!)
  })

  it('认证失败: 抛可读错误,且 socket 已静默(关闭期的非法帧不再变未捕获异常)', async () => {
    sockets = []
    // 让工厂产出「认证被拒」的 socket
    const failing = new WecomWsClient({
      botId: 'bot-1',
      secret: 'bad',
      onMessage: vi.fn(),
      wsFactory: (url) => {
        const ws = new FakeWs(url)
        ws.authErrcode = 40001
        sockets.push(ws)
        queueMicrotask(() => ws.emit('open'))
        return ws
      },
    })
    await expect(failing.connect()).rejects.toThrow('企微认证失败')
    expect(failing.isConnected()).toBe(false)
    expectSilenced(sockets[0]!)
  })

  it('握手期间 stop(): 代数失配的旧 socket 被静默关闭,不复活', async () => {
    autoOpen = false
    const pending = client.connect()
    await Promise.resolve()
    client.stop()
    sockets[0]!.emit('open')
    await pending
    expect(client.isConnected()).toBe(false)
    expectSilenced(sockets[0]!)
  })

  it('认证等待期间 stop(): 迟到的认证收尾不得复活旧 socket,且旧 socket 已静默', async () => {
    const slowAuth = new WecomWsClient({
      botId: 'bot-1',
      secret: 'secret',
      onMessage: vi.fn(),
      wsFactory: (url) => {
        // 订阅帧不应答:连接已建立(this.ws 已赋值)但认证结果未到
        const ws = new FakeWs(url)
        ws.autoAnswer = false
        sockets.push(ws)
        queueMicrotask(() => ws.emit('open'))
        return ws
      },
    })
    const pending = slowAuth.connect()
    await vi.waitFor(() => expect(slowAuth.isConnected()).toBe(true))
    const ws = sockets[0]!
    slowAuth.stop()
    expectSilenced(ws)
    // 认证等待超时(AUTH_TIMEOUT_MS)的续体在 stop 之后才执行 → 代数失配分支
    await vi.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS)
    await pending
    expect(slowAuth.isConnected()).toBe(false)
    // 超时续体对已废弃 socket 再收尾一次:仍只有一个 error 汇、不叠加
    expectSilenced(ws)
  })

  it('心跳死线 teardown: 被换下的旧 socket 已静默', async () => {
    await client.connect()
    const ws = sockets[0]!
    ws.autoAnswer = false
    // 第 1、2 拍未确认各 +1,第 3 拍判定死线(missedPong >= MAX_MISSED_PONG)
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3)
    expect(client.isConnected()).toBe(false)
    expectSilenced(ws)
  })

  it('disconnected_event 接管: 停止后的 socket 已静默', async () => {
    await client.connect()
    const ws = sockets[0]!
    ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          cmd: 'aibot_event_callback',
          body: { event: { eventtype: 'disconnected_event' } },
        }),
      ),
    )
    expect(client.isConnected()).toBe(false)
    expectSilenced(ws)
  })
})

describe('DingtalkStreamClient — 收尾后不留无 error 监听的窗口', () => {
  let sockets: FakeWs[]
  let client: DingtalkStreamClient
  const fetchImpl = vi.fn(async (url: string) => {
    if (String(url).endsWith('/connections/open')) {
      return new Response(JSON.stringify({ endpoint: 'wss://gw.test/connect', ticket: 't' }))
    }
    return new Response('{}')
  })

  beforeEach(() => {
    vi.useFakeTimers()
    sockets = []
    client = new DingtalkStreamClient({
      clientId: 'id',
      clientSecret: 'secret',
      onMessage: vi.fn(),
      fetchImpl: fetchImpl as never,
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

  it('正常连接不受影响(回归锚)', async () => {
    await client.connect()
    expect(sockets[0]!.closedWith).toBeNull()
    expect(sockets[0]!.listenerCount('error')).toBe(1)
  })

  it('forceReconnect: 被换下的旧 socket 已静默', async () => {
    await client.connect()
    const ws = sockets[0]!
    client.forceReconnect('test')
    expectSilenced(ws)
  })

  it('服务端 disconnect 通知: 旧 socket 已静默', async () => {
    await client.connect()
    const ws = sockets[0]!
    ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({ type: 'SYSTEM', headers: { topic: 'disconnect' }, data: '{}' }),
      ),
    )
    expectSilenced(ws)
  })

  it('ws close 事件驱动的 teardown: 旧 socket 已静默', async () => {
    await client.connect()
    const ws = sockets[0]!
    ws.emit('close', 1006, Buffer.from(''))
    expectSilenced(ws)
  })
})

describe('QqGatewayClient — 握手失败不留无 error 监听的死连接', () => {
  let sockets: FakeWs[]
  let autoOpen: boolean
  const fetchImpl = vi.fn(async (url: string) => {
    if (String(url).endsWith('/app/getAppAccessToken')) {
      return new Response(JSON.stringify({ access_token: 'tok', expires_in: 7200 }))
    }
    return new Response(JSON.stringify({ url: 'wss://qq.test/gateway' }))
  })
  function create(): QqGatewayClient {
    return new QqGatewayClient({
      appId: 'app',
      clientSecret: 'secret',
      fetchImpl: fetchImpl as never,
      onDispatch: vi.fn(),
      wsFactory: (url) => {
        const ws = new FakeWs(url)
        sockets.push(ws)
        if (autoOpen) queueMicrotask(() => ws.emit('open'))
        return ws
      },
    })
  }

  beforeEach(() => {
    sockets = []
    autoOpen = true
  })

  it('握手报错: connect 拒绝、socket 被静默关闭(不再留着无监听的死连接)', async () => {
    autoOpen = false
    const gateway = create()
    const pending = gateway.connect()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    const ws = sockets[0]!
    ws.emit('error', new Error('Unexpected server response: 502'))
    await expect(pending).rejects.toThrow('502')
    // 握手失败后的迟到错误(原实现:error 监听已被 cleanup 摘掉 → 未捕获异常)
    expectSilenced(ws)
  })

  it('正常连接 + stop(): 不抛(回归锚)', async () => {
    const gateway = create()
    await gateway.connect()
    const ws = sockets[0]!
    gateway.stop()
    expect(() => ws.emit('error', new Error('late'))).not.toThrow()
  })
})
