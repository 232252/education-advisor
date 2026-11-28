// =============================================================
// batch 200 — 合并带入的两个新 WebSocket 客户端的关停与在途启动
//   yuanbao/ws-client(YuanbaoWsClient)与 xiaoyi/connection(XiaoyiConnection)
//
// 两个客户端都写于主线的关停加固(batch49/78/79/80/177/181/182/197)之前,同型缺陷:
//   1) 收尾「removeAllListeners 再 close」→ 关闭期迟到 error 成未捕获异常(batch197 型);
//   2) 握手失败后 this.ws 仍指着一条无监听、未关闭的死连接(元宝),迟到 error 无人接;
//   3) 没有连接代数:stop() 落在「取 token / 握手」的 await 中间时,续体照样把连接建起来
//      —— 关掉之后才连上,心跳定时器随之复活(僵尸连接);
//   4) 元宝握手/认证只等超时:对端在认证期间断开要干等 SEND_TIMEOUT_MS(30s);
//      服务端下发的心跳间隔未做上限,uint32 上限值 ×1000ms 溢出 Node 定时器上限,
//      setInterval 把它截成 1ms → 心跳帧洪泛(QQ batch85 同型);
//   5) 小艺备份链路默认指向裸 IP 且关闭 TLS 校验 —— 改为显式配置才启用。
//
// 契约:
//   - 收尾后的 socket 恰有一个 no-op error 汇,且已被关闭;
//   - stop() 之后再到达的 open / 认证应答 / 取 token 结果都不得让连接复活;
//   - 握手或认证失败:连接尝试立即落定并抛可读错误,socket 已收尾;
//   - 正常连接、断线退避重连、心跳、收发不受影响(回归锚)。
// =============================================================

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { xiaoyiManifest } from '../../../src/main/services/channels/adapters/xiaoyi/manifest'
import {
  AUTH_ALREADY_CODE,
  CMD_AUTH_BIND,
  CMD_KICKOUT,
  CMD_PING,
  CMD_TYPE_PUSH,
  CMD_TYPE_RESPONSE,
  CONNECTION_TIMEOUT_MS as YB_CONNECTION_TIMEOUT_MS,
  HEARTBEAT_INTERVAL_MS as YB_HEARTBEAT_INTERVAL_MS,
  MODULE_BIZ,
  MODULE_CONN_ACCESS,
  RECONNECT_DELAYS_MS as YB_RECONNECT_DELAYS_MS,
  SEND_TIMEOUT_MS,
} from '../../../src/main/services/channels/adapters/yuanbao/constants'
import {
  encodeConnMsg,
  encodePb,
  initYuanbaoProto,
} from '../../../src/main/services/channels/adapters/yuanbao/codec'
import { YuanbaoWsClient } from '../../../src/main/services/channels/adapters/yuanbao/ws-client'
import {
  CONNECTION_TIMEOUT_MS as XY_CONNECTION_TIMEOUT_MS,
  DEFAULT_WS_URL,
} from '../../../src/main/services/channels/adapters/xiaoyi/constants'
import {
  resolveXiaoyiEndpoints,
  XiaoyiConnection,
} from '../../../src/main/services/channels/adapters/xiaoyi/connection'

/** 假 WebSocket:记录上行帧与关闭参数,可手动注入事件 */
class FakeWs extends EventEmitter {
  sent: Buffer[] = []
  closedWith: unknown[] | null = null
  readyState = 1
  constructor(public url: string, public init?: unknown) {
    super()
  }
  send(data: string | Buffer): void {
    this.sent.push(Buffer.isBuffer(data) ? data : Buffer.from(data))
  }
  close(...args: unknown[]): void {
    this.closedWith = args
    this.readyState = 3
  }
  /** 注入一条下行二进制帧 */
  feed(buf: Buffer | null): void {
    if (buf) this.emit('message', buf)
  }
}

/** 收尾契约:已关闭 + 恰一个 error 汇 + 打 error 不抛 */
function expectSilenced(ws: FakeWs): void {
  expect(ws.closedWith, 'socket 应被关闭').not.toBeNull()
  expect(ws.listenerCount('error'), '收尾后应恰有一个 no-op error 汇').toBe(1)
  expect(() => ws.emit('error', new Error('late frame after close'))).not.toThrow()
}

function authRsp(status: number): Buffer | null {
  return encodeConnMsg(
    {
      cmdType: CMD_TYPE_RESPONSE,
      cmd: CMD_AUTH_BIND,
      seqNo: 1,
      msgId: 'm-auth',
      module: MODULE_CONN_ACCESS,
      status,
    },
    null,
  )
}

describe('YuanbaoWsClient — 关停与在途启动', () => {
  let sockets: FakeWs[]
  let autoOpen: boolean
  /** 为 true 时 getToken 挂起,直到测试调用 releaseToken() */
  let holdToken: boolean
  let releaseToken: () => void
  let statuses: string[]
  let client: YuanbaoWsClient

  function create(): YuanbaoWsClient {
    return new YuanbaoWsClient({
      tokenManager: {
        getToken: () =>
          new Promise<{ botId: string; source: string; token: string }>((resolve) => {
            releaseToken = () => resolve({ botId: 'bot-1', source: 's', token: 't' })
            if (!holdToken) releaseToken()
          }),
        forceRefresh: async () => ({ botId: 'bot-1', source: 's', token: 't2' }),
      } as never,
      wsUrl: 'wss://yb.test/ws',
      onInbound: vi.fn(),
      onStatus: (s) => statuses.push(s),
      wsFactory: (url) => {
        const ws = new FakeWs(url)
        sockets.push(ws)
        if (autoOpen) queueMicrotask(() => ws.emit('open'))
        return ws as never
      },
    })
  }

  /** 建立一条已认证的连接 */
  async function connectAuthenticated(): Promise<FakeWs> {
    const pending = client.connect()
    await vi.waitFor(() => expect(sockets[0]?.sent.length).toBe(1))
    sockets[0]!.feed(authRsp(0))
    await pending
    return sockets[0]!
  }

  beforeEach(() => {
    vi.useFakeTimers()
    initYuanbaoProto()
    sockets = []
    autoOpen = true
    holdToken = false
    releaseToken = () => undefined
    statuses = []
    client = create()
  })
  afterEach(() => {
    client.stop()
    vi.useRealTimers()
  })

  it('正常连接: open → 发 AuthBind → 认证通过 → connected(回归锚)', async () => {
    const ws = await connectAuthenticated()
    expect(client.isConnected).toBe(true)
    expect(client.currentBotId).toBe('bot-1')
    expect(ws.listenerCount('error')).toBe(1)
    expect(ws.closedWith).toBeNull()
    client.stop()
    expect(client.isConnected).toBe(false)
    expectSilenced(ws)
  })

  it('stop() 之后的心跳不再发出(定时器随连接收尾)', async () => {
    const ws = await connectAuthenticated()
    client.stop()
    const sentBefore = ws.sent.length
    await vi.advanceTimersByTimeAsync(YB_HEARTBEAT_INTERVAL_MS * 3)
    expect(ws.sent.length).toBe(sentBefore)
  })

  it('取 token 期间 stop(): token 迟到也不建连(原实现会复活成僵尸连接)', async () => {
    holdToken = true
    autoOpen = false
    const pending = client.connect()
    await Promise.resolve()
    client.stop()
    releaseToken()
    await pending
    expect(sockets).toHaveLength(0)
    expect(client.isConnected).toBe(false)
  })

  it('握手期间 stop(): 迟到的 open 不发 AuthBind、不连上,socket 已静默', async () => {
    autoOpen = false
    const pending = client.connect()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    client.stop()
    await pending
    sockets[0]!.emit('open')
    await Promise.resolve()
    expect(sockets[0]!.sent).toHaveLength(0)
    expect(client.isConnected).toBe(false)
    expectSilenced(sockets[0]!)
  })

  it('认证等待期间 stop(): 迟到的认证应答不复活连接', async () => {
    const pending = client.connect()
    await vi.waitFor(() => expect(sockets[0]?.sent.length).toBe(1))
    client.stop()
    await pending
    sockets[0]!.feed(authRsp(0))
    await Promise.resolve()
    expect(client.isConnected).toBe(false)
    expectSilenced(sockets[0]!)
  })

  it('握手超时: 立即落定并抛可读错误,socket 已收尾(不留无监听的死连接)', async () => {
    autoOpen = false
    const pending = client.connect()
    const assertion = expect(pending).rejects.toThrow(/timeout/i)
    await vi.advanceTimersByTimeAsync(YB_CONNECTION_TIMEOUT_MS)
    await assertion
    expectSilenced(sockets[0]!)
    expect(client.isConnected).toBe(false)
  })

  it('握手报错: 抛出后 socket 已静默(迟到错误不再成未捕获异常)', async () => {
    autoOpen = false
    const pending = client.connect()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    const assertion = expect(pending).rejects.toThrow('tls boom')
    sockets[0]!.emit('error', new Error('tls boom'))
    await assertion
    expectSilenced(sockets[0]!)
  })

  it('认证期间对端断开: 立即失败,不干等 SEND_TIMEOUT_MS', async () => {
    const pending = client.connect()
    await vi.waitFor(() => expect(sockets[0]?.sent.length).toBe(1))
    const assertion = expect(pending).rejects.toThrow(/AuthBind|断开/)
    sockets[0]!.emit('close', 1006, Buffer.from(''))
    await assertion
    expect(vi.getTimerCount()).toBe(0)
    expectSilenced(sockets[0]!)
  })

  it('认证被拒: 抛可读错误并收尾;重复认证码(AUTH_ALREADY)视为成功', async () => {
    const pending = client.connect()
    await vi.waitFor(() => expect(sockets[0]?.sent.length).toBe(1))
    const assertion = expect(pending).rejects.toThrow(/AuthBind failed/)
    sockets[0]!.feed(authRsp(41103))
    await assertion
    expectSilenced(sockets[0]!)

    sockets = []
    const again = client.connect()
    await vi.waitFor(() => expect(sockets[0]?.sent.length).toBe(1))
    sockets[0]!.feed(authRsp(AUTH_ALREADY_CODE))
    await again
    expect(client.isConnected).toBe(true)
  })

  it('服务端下发的心跳间隔过大(超出定时器上限)不会溢出成洪泛定时器', async () => {
    const ws = await connectAuthenticated()
    // PingRsp.heartInterval 是 uint32(秒)。取上限值 ×1000ms 超过 Node 定时器上限
    // (2^31-1 ms),setInterval 会把它截成 1ms —— 心跳帧洪泛。
    const pingRsp = encodeConnMsg(
      {
        cmdType: CMD_TYPE_RESPONSE,
        cmd: CMD_PING,
        seqNo: 2,
        msgId: 'm-ping',
        module: MODULE_CONN_ACCESS,
      },
      encodePb('trpc.yuanbao.conn_common.PingRsp', { heartInterval: 4294967295 }),
    )
    ws.feed(pingRsp)
    // 断言采用的心跳间隔被钳在 Node 定时器安全区间内(假定时器不会复现真实的溢出
    // 截断,所以直接看计算结果),而不是等真实时间观察洪泛。
    expect(client.heartbeatIntervalMs).toBe(2 ** 31 - 1)
    const sentBefore = ws.sent.length
    await vi.advanceTimersByTimeAsync(500)
    expect(ws.sent.length, '500ms 内不应发出任何心跳').toBe(sentBefore)
  })

  it('收到非法帧不产生未处理拒绝,连接保持', async () => {
    const ws = await connectAuthenticated()
    ws.feed(Buffer.from([0xff, 0xff, 0xff, 0xff, 0x00]))
    await Promise.resolve()
    expect(client.isConnected).toBe(true)
  })

  it('连接后断线: 按退避表重连,新连接重新认证', async () => {
    const ws = await connectAuthenticated()
    ws.emit('close', 1006, Buffer.from(''))
    expect(client.isConnected).toBe(false)
    await vi.advanceTimersByTimeAsync(YB_RECONNECT_DELAYS_MS[0]!)
    await vi.waitFor(() => expect(sockets[1]?.sent.length).toBe(1))
    sockets[1]!.feed(authRsp(0))
    await vi.waitFor(() => expect(client.isConnected).toBe(true))
    expect(sockets).toHaveLength(2)
  })

  it('被服务端踢下线(kickout): 不重连,状态落 error', async () => {
    const ws = await connectAuthenticated()
    const kick = encodeConnMsg(
      {
        cmdType: CMD_TYPE_PUSH,
        cmd: CMD_KICKOUT,
        seqNo: 3,
        msgId: 'm-kick',
        module: MODULE_CONN_ACCESS,
      },
      null,
    )
    ws.feed(kick)
    await vi.advanceTimersByTimeAsync(YB_RECONNECT_DELAYS_MS.at(-1)! * 2)
    expect(sockets).toHaveLength(1)
    expect(client.isConnected).toBe(false)
    expect(statuses.at(-1)).toBe('error')
  })
})

describe('XiaoyiConnection — 关停与在途启动', () => {
  let sockets: FakeWs[]
  let autoOpen: boolean
  let onDisconnect: ReturnType<typeof vi.fn>
  let conn: XiaoyiConnection

  function create(): XiaoyiConnection {
    return new XiaoyiConnection({
      serverName: 'primary',
      wsUrl: 'wss://xy.test/ws',
      ak: 'ak',
      sk: 'sk',
      agentId: 'agent-1',
      onMessage: vi.fn(),
      onDisconnect,
      wsFactory: (url, init) => {
        const ws = new FakeWs(url, init)
        sockets.push(ws)
        if (autoOpen) queueMicrotask(() => ws.emit('open'))
        return ws as never
      },
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    sockets = []
    autoOpen = true
    onDisconnect = vi.fn()
    conn = create()
  })
  afterEach(() => {
    void conn.disconnect()
    vi.useRealTimers()
  })

  it('正常连接: 发 init、起心跳、可发送(回归锚)', async () => {
    expect(await conn.connect()).toBe(true)
    const ws = sockets[0]!
    expect(ws.sent).toHaveLength(1)
    expect(JSON.parse(ws.sent[0]!.toString())).toMatchObject({ msgType: 'clawd_bot_init' })
    expect(conn.sendJson({ hello: 1 })).toBe(true)
    expect(ws.listenerCount('error')).toBe(1)
  })

  it('disconnect(): socket 已静默,不再触发 onDisconnect', async () => {
    expect(await conn.connect()).toBe(true)
    await conn.disconnect()
    expectSilenced(sockets[0]!)
    expect(onDisconnect).not.toHaveBeenCalled()
    expect(conn.connected).toBe(false)
  })

  it('握手期间 disconnect(): 连接尝试立即落定为失败,迟到的 open 不复活', async () => {
    autoOpen = false
    const pending = conn.connect()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    await conn.disconnect()
    await expect(pending).resolves.toBe(false)
    sockets[0]!.emit('open')
    await Promise.resolve()
    expect(sockets[0]!.sent).toHaveLength(0)
    expect(conn.connected).toBe(false)
    expectSilenced(sockets[0]!)
    expect(onDisconnect).not.toHaveBeenCalled()
  })

  it('握手超时 / 报错: 返回 false 并收尾', async () => {
    autoOpen = false
    const pending = conn.connect()
    await vi.advanceTimersByTimeAsync(XY_CONNECTION_TIMEOUT_MS)
    await expect(pending).resolves.toBe(false)
    expectSilenced(sockets[0]!)

    sockets = []
    const failing = conn.connect()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    sockets[0]!.emit('error', new Error('boom'))
    await expect(failing).resolves.toBe(false)
    expectSilenced(sockets[0]!)
  })

  it('运行期断线: 上报 onDisconnect 一次,心跳停止,重连后恢复', async () => {
    expect(await conn.connect()).toBe(true)
    const ws = sockets[0]!
    ws.emit('close', 1006, Buffer.from(''))
    expect(onDisconnect).toHaveBeenCalledTimes(1)
    expect(conn.connected).toBe(false)
    const sentBefore = ws.sent.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ws.sent.length).toBe(sentBefore)

    expect(await conn.connect()).toBe(true)
    expect(sockets).toHaveLength(2)
  })
})

describe('小艺备份链路 — 默认不启用关闭 TLS 校验的裸 IP 链路', () => {
  it('manifest 的备份地址默认留空(需教师显式填写才启用)', () => {
    const backup = xiaoyiManifest.configSchema.find((f) => f.name === 'wsUrlBackup')
    expect(backup?.default).toBe('')
    expect(backup?.label).toMatch(/可选/)
    expect(xiaoyiManifest.description).not.toMatch(/默认/)
  })

  it('未配置备份地址时只有主链路;配置后才追加备份链路,且仅 IP 地址才跳过证书校验', () => {
    const onlyPrimary = resolveXiaoyiEndpoints({ wsUrl: '' })
    expect(onlyPrimary).toEqual([
      { serverName: 'primary', wsUrl: DEFAULT_WS_URL, tlsVerifyOff: false },
    ])

    const byIp = resolveXiaoyiEndpoints({ wsUrlBackup: 'wss://116.63.174.231/openclaw/v1/ws/link' })
    expect(byIp).toHaveLength(2)
    expect(byIp[1]).toMatchObject({ serverName: 'backup', tlsVerifyOff: true })

    const byDomain = resolveXiaoyiEndpoints({ wsUrlBackup: 'wss://backup.example.com/x' })
    expect(byDomain[1]).toMatchObject({ serverName: 'backup', tlsVerifyOff: false })

    // 空白串等同未配置
    expect(resolveXiaoyiEndpoints({ wsUrlBackup: '   ' })).toHaveLength(1)
  })
})

describe('适配器层 — 连接在途时断开 / 重复连接', () => {
  /** 可手动落定的假 WS 客户端基类 */
  class PendingClient {
    static instances: PendingClient[] = []
    isConnected = false
    currentBotId = ''
    stopped = false
    protected settle: ((ok: boolean) => void) | null = null
    constructor() {
      PendingClient.instances.push(this)
    }
    connect(): Promise<void> {
      return new Promise<void>((resolve) => {
        this.settle = () => resolve()
      })
    }
    /** 与真实客户端一致:stop() 让在途的 connect() 静默落定 */
    stop(): void {
      this.stopped = true
      this.isConnected = false
      this.settle?.(false)
    }
  }

  afterEach(() => {
    vi.doUnmock('../../../src/main/services/channels/adapters/yuanbao/ws-client')
    vi.doUnmock('../../../src/main/services/channels/adapters/yuanbao/auth')
    vi.doUnmock('../../../src/main/services/channels/adapters/xiaoyi/connection')
  })

  it('元宝适配器: 连接在途时 disconnect() → 不标成已连接、不报错误', async () => {
    PendingClient.instances = []
    vi.doMock('../../../src/main/services/channels/adapters/yuanbao/ws-client', () => ({
      YuanbaoWsClient: PendingClient,
    }))
    vi.doMock('../../../src/main/services/channels/adapters/yuanbao/auth', () => ({
      YuanbaoTokenManager: class {
        close(): void {}
      },
    }))
    const mod = await import('../../../src/main/services/channels/adapters/yuanbao/index')
    const adapter = new mod.YuanbaoChannelAdapter()
    const statuses: string[] = []
    const ctx = {
      config: { appId: 'app-1' },
      getSecret: async () => 'secret',
      bridge: { onMessage: vi.fn(), onStatus: (s: { status: string }) => statuses.push(s.status) },
      filesDir: '/unused',
      getWin: () => null,
    }
    const pending = adapter.connect(ctx as never)
    await vi.waitFor(() => expect(PendingClient.instances).toHaveLength(1))
    await adapter.disconnect()
    await pending
    expect(adapter.getStatus().status).toBe('disabled')
    expect(statuses).not.toContain('connected')
    expect(statuses).not.toContain('error')
  })

  it('元宝适配器: 未断开就再连 → 旧客户端被收掉,不留僵尸', async () => {
    PendingClient.instances = []
    vi.doMock('../../../src/main/services/channels/adapters/yuanbao/ws-client', () => ({
      YuanbaoWsClient: PendingClient,
    }))
    vi.doMock('../../../src/main/services/channels/adapters/yuanbao/auth', () => ({
      YuanbaoTokenManager: class {
        close(): void {}
      },
    }))
    const mod = await import('../../../src/main/services/channels/adapters/yuanbao/index')
    const adapter = new mod.YuanbaoChannelAdapter()
    const statuses: string[] = []
    const ctx = {
      config: { appId: 'app-1' },
      getSecret: async () => 'secret',
      bridge: { onMessage: vi.fn(), onStatus: (s: { status: string }) => statuses.push(s.status) },
      filesDir: '/unused',
      getWin: () => null,
    }
    const first = adapter.connect(ctx as never)
    await vi.waitFor(() => expect(PendingClient.instances).toHaveLength(1))
    const oldClient = PendingClient.instances[0]!
    const second = adapter.connect(ctx as never)
    await vi.waitFor(() => expect(PendingClient.instances).toHaveLength(2))
    expect(oldClient.stopped, '旧客户端应被 stop').toBe(true)
    const newClient = PendingClient.instances[1]!
    newClient.isConnected = true
    newClient.currentBotId = 'bot-2'
    ;(newClient as unknown as { settle(ok: boolean): void }).settle(true)
    await Promise.all([first, second])
    expect(adapter.getStatus().status).toBe('connected')
    expect(statuses.filter((s) => s === 'connected')).toHaveLength(1)
    await adapter.disconnect()
    expect(newClient.stopped).toBe(true)
  })

  it('小艺适配器: 连接在途时 disconnect() → connect() 正常落定,不报错误', async () => {
    class PendingLink {
      static instances: PendingLink[] = []
      connected = false
      private settle: ((ok: boolean) => void) | null = null
      constructor() {
        PendingLink.instances.push(this)
      }
      connect(): Promise<boolean> {
        return new Promise<boolean>((resolve) => {
          this.settle = resolve
        })
      }
      async disconnect(): Promise<void> {
        this.connected = false
        this.settle?.(false)
      }
      sendJson(): boolean {
        return false
      }
    }
    PendingLink.instances = []
    vi.doMock(
      '../../../src/main/services/channels/adapters/xiaoyi/connection',
      async (importOriginal) => {
        const actual =
          await importOriginal<
            typeof import('../../../src/main/services/channels/adapters/xiaoyi/connection')
          >()
        return { ...actual, XiaoyiConnection: PendingLink }
      },
    )
    const mod = await import('../../../src/main/services/channels/adapters/xiaoyi/index')
    const adapter = new mod.XiaoyiChannelAdapter()
    const statuses: string[] = []
    const ctx = {
      config: { accessKey: 'ak', agentId: 'a1' },
      getSecret: async () => 'sk',
      bridge: { onMessage: vi.fn(), onStatus: (s: { status: string }) => statuses.push(s.status) },
      filesDir: '/unused',
      getWin: () => null,
    }
    const pending = adapter.connect(ctx as never)
    await vi.waitFor(() => expect(PendingLink.instances).toHaveLength(1))
    await adapter.disconnect()
    await expect(pending).resolves.toBeUndefined()
    expect(adapter.getStatus().status).toBe('disabled')
    expect(statuses).not.toContain('error')
  })
})
