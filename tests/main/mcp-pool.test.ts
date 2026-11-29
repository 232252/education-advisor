// =============================================================
// batch 269 — MCP 连接池(mcp/pool.ts)的行为测试(整份文件此前没有用例)
//
// 只替换传输层(connection)与协议层(protocol)两个外部源,用手控的闸门把「连接进行到一半」钉住。
// 顺带照出的缺陷:
//   ① 全部断开(reloadConfig / destroy)时还在连接中的 server,连完之后照样把自己插回池里,用的是
//      旧配置 —— 注释里写的「清锁避免插回」只能删掉 Map 里的 Promise,拦不住 doConnect 继续;
//   ② 清锁之后再连同一个 server,旧连接的 finally 会把新连接的锁删掉,第三个调用方又会再 spawn 一次;
//   ③ 没有「断开单个 server」的入口:协调器三处各写一遍「等 inflight → 断开 → 删条目」,其中改配置 /
//      删除两处外面包了 clientsMap.has(id) —— 正在首连的 server 还不在 clients 里,整段被跳过。
// 契约:连接有自己的代数;全部断开时代数加一,进行中的连接连完后自己收尾、不进池、明确报错。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpServerConfig } from '@shared/types'

import type { MCPClient } from '../../src/main/services/mcp/types'

const transport = vi.hoisted(() => ({
  connect: vi.fn<(client: MCPClient, server: McpServerConfig) => Promise<void>>(),
  disconnect: vi.fn<(client: MCPClient) => Promise<void>>(),
  listTools: vi.fn<() => Promise<unknown[]>>(),
  callTool: vi.fn(),
}))

vi.mock('../../src/main/services/mcp/connection', () => ({
  connectTransport: transport.connect,
  disconnectClient: transport.disconnect,
}))
vi.mock('../../src/main/services/mcp/protocol', () => ({
  requestListTools: transport.listTools,
  callToolInternal: transport.callTool,
}))

import { McpClientPool } from '../../src/main/services/mcp/pool'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** 只让微任务跑几轮,不碰定时器(慢调度器下也稳定) */
async function tick(rounds = 6) {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

function cfg(id = 'a', over: Partial<McpServerConfig> = {}): McpServerConfig {
  return { id, name: id, enabled: true, transport: 'stdio', command: 'npx', args: ['-y', id], ...over }
}

const clientOf = (call: number) => transport.connect.mock.calls[call]?.[0] as MCPClient | undefined

beforeEach(() => {
  vi.clearAllMocks()
  transport.connect.mockImplementation(async (client) => {
    client.connected = true
  })
  transport.disconnect.mockImplementation(async (client) => {
    client.connected = false
  })
  transport.listTools.mockImplementation(async () => [{ name: 't1' }])
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('连接与复用', () => {
  it('首次连接:握手后列工具并进池;之后的调用复用同一个 client', async () => {
    const pool = new McpClientPool()
    const first = await pool.ensureConnected(cfg())
    const second = await pool.ensureConnected(cfg())
    expect(second).toBe(first)
    expect(transport.connect).toHaveBeenCalledTimes(1)
    expect(pool.clientsMap.get('a')).toBe(first)
    expect(first.connected).toBe(true)
    expect(first.tools).toEqual([{ name: 't1' }])
    expect(pool.connectingMap.size).toBe(0)
  })

  it('并发调用同一个 server 只连一次,拿到的是同一个 client', async () => {
    const pool = new McpClientPool()
    const started = deferred()
    const gate = deferred()
    transport.connect.mockImplementation(async (client) => {
      started.resolve()
      await gate.promise
      client.connected = true
    })
    const calls = [
      pool.ensureConnected(cfg()),
      pool.ensureConnected(cfg()),
      pool.ensureConnected(cfg()),
    ]
    await started.promise
    expect(transport.connect).toHaveBeenCalledTimes(1)
    gate.resolve()
    const [a, b, c] = await Promise.all(calls)
    expect(a).toBe(b)
    expect(b).toBe(c)
    expect(transport.connect).toHaveBeenCalledTimes(1)
  })

  it('不同 server 各连各的', async () => {
    const pool = new McpClientPool()
    const [a, b] = await Promise.all([pool.ensureConnected(cfg('a')), pool.ensureConnected(cfg('b'))])
    expect(a.serverId).toBe('a')
    expect(b.serverId).toBe('b')
    expect(pool.clientsMap.size).toBe(2)
  })

  it('池里的 client 已经断了(子进程退出等):重连前先断开旧的,换一个新的', async () => {
    const pool = new McpClientPool()
    const old = await pool.ensureConnected(cfg())
    old.connected = false
    const fresh = await pool.ensureConnected(cfg())
    expect(fresh).not.toBe(old)
    expect(transport.disconnect).toHaveBeenCalledWith(old)
    expect(pool.clientsMap.get('a')).toBe(fresh)
  })

  it('连接失败:已持有的传输被清理,不留 client、不留锁,错误原样抛出;下一次能重新连', async () => {
    const pool = new McpClientPool()
    transport.connect.mockImplementationOnce(async (client) => {
      client.childProcess = {} as MCPClient['childProcess']
      throw new Error('spawn failed')
    })
    await expect(pool.ensureConnected(cfg())).rejects.toThrow('spawn failed')
    expect(transport.disconnect).toHaveBeenCalledTimes(1)
    expect(transport.disconnect.mock.calls[0][0].childProcess).toBeDefined()
    expect(pool.clientsMap.size).toBe(0)
    expect(pool.connectingMap.size).toBe(0)

    const retry = await pool.ensureConnected(cfg())
    expect(retry.connected).toBe(true)
    expect(pool.clientsMap.get('a')).toBe(retry)
  })

  it('列工具失败:连接照样可用,记下 lastError', async () => {
    const pool = new McpClientPool()
    transport.listTools.mockRejectedValueOnce(new Error('listTools boom'))
    const client = await pool.ensureConnected(cfg())
    expect(client.connected).toBe(true)
    expect(client.tools).toEqual([])
    expect(client.lastError).toBe('listTools failed: listTools boom')
    expect(pool.clientsMap.get('a')).toBe(client)
  })
})

describe('全部断开与进行中的连接', () => {
  it('disconnectAll:断开池里所有 client 并清空', async () => {
    const pool = new McpClientPool()
    const [a, b] = await Promise.all([pool.ensureConnected(cfg('a')), pool.ensureConnected(cfg('b'))])
    await pool.disconnectAll()
    expect(transport.disconnect).toHaveBeenCalledWith(a)
    expect(transport.disconnect).toHaveBeenCalledWith(b)
    expect(pool.clientsMap.size).toBe(0)
  })

  it('disconnectAll 等待断开期间新连进来的 server:留在池里,不被一并清掉', async () => {
    const pool = new McpClientPool()
    const slow = await pool.ensureConnected(cfg('slow'))
    const gate = deferred()
    let first = true
    transport.disconnect.mockImplementation(async (client) => {
      client.connected = false
      if (client === slow && first) {
        first = false
        await gate.promise
      }
    })
    const disconnecting = pool.disconnectAll()
    await tick()
    expect(slow.connected).toBe(false)

    const newcomer = await pool.ensureConnected(cfg('newcomer'))
    gate.resolve()
    await disconnecting

    expect(pool.clientsMap.has('slow')).toBe(false)
    expect(pool.clientsMap.get('newcomer')).toBe(newcomer)
    expect(newcomer.connected).toBe(true)
  })

  it('全部断开时还在连接中的 server:连完后自己收尾,不进池,调用方拿到明确的错误', async () => {
    const pool = new McpClientPool()
    const started = deferred()
    const gate = deferred()
    transport.connect.mockImplementation(async (client) => {
      started.resolve()
      await gate.promise
      client.connected = true
    })
    const inflight = pool.ensureConnected(cfg())
    await started.promise

    await pool.disconnectAll()
    gate.resolve()

    await expect(inflight).rejects.toThrow(/superseded/)
    expect(transport.disconnect).toHaveBeenCalledWith(clientOf(0))
    expect(pool.clientsMap.size).toBe(0)
    expect(pool.connectingMap.size).toBe(0)
  })

  it('全部断开后立刻重连同一个 server:新连接的锁不被旧连接的收尾删掉,旧 client 不泄漏', async () => {
    const pool = new McpClientPool()
    const staleStarted = deferred()
    const staleGate = deferred()
    const freshStarted = deferred()
    const freshGate = deferred()
    let staleClient: MCPClient | undefined
    let freshClient: MCPClient | undefined
    transport.connect.mockImplementation(async (client) => {
      if (!staleClient) {
        staleClient = client
        staleStarted.resolve()
        await staleGate.promise
      } else {
        freshClient = client
        freshStarted.resolve()
        await freshGate.promise
      }
      client.connected = true
    })
    const stale = pool.ensureConnected(cfg('a', { args: ['-y', 'old'] }))
    await staleStarted.promise
    await pool.disconnectAll()

    const fresh = pool.ensureConnected(cfg('a', { args: ['-y', 'new'] }))
    // 全部断开后旧锁必须已放下:否则这次调用会拿到那个注定失败的旧 Promise,而不是发起新连接
    await Promise.race([
      freshStarted.promise,
      tick(200).then(() => {
        throw new Error('全部断开之后没有发起新连接(旧锁没放下)')
      }),
    ])

    staleGate.resolve()
    await expect(stale).rejects.toThrow(/superseded/)
    // 旧连接的收尾不许把新连接的锁删掉:第三个调用方仍复用进行中的连接,不再 spawn 一次
    expect(pool.connectingMap.has('a')).toBe(true)
    const third = pool.ensureConnected(cfg('a', { args: ['-y', 'new'] }))
    expect(transport.connect).toHaveBeenCalledTimes(2)

    freshGate.resolve()
    const [client, again] = await Promise.all([fresh, third])
    expect(again).toBe(client)
    expect(client).toBe(freshClient)
    expect(client.config.args).toEqual(['-y', 'new'])
    expect(pool.clientsMap.get('a')).toBe(client)
    expect(transport.disconnect).toHaveBeenCalledWith(staleClient)
    expect(transport.disconnect).not.toHaveBeenCalledWith(freshClient)
  })
})

describe('断开单个 server', () => {
  it('正在连接(还没进池)的 server:等它连完再断开并移出', async () => {
    const pool = new McpClientPool()
    const started = deferred()
    const gate = deferred()
    transport.connect.mockImplementation(async (client) => {
      started.resolve()
      await gate.promise
      client.connected = true
    })
    const inflight = pool.ensureConnected(cfg())
    await started.promise

    let settled = false
    const disconnecting = pool.disconnect('a').then(() => {
      settled = true
    })
    await tick()
    expect(settled).toBe(false)
    expect(transport.disconnect).not.toHaveBeenCalled()

    gate.resolve()
    const client = await inflight
    await disconnecting
    expect(transport.disconnect).toHaveBeenCalledWith(client)
    expect(pool.clientsMap.has('a')).toBe(false)
  })

  it('正在连接的 server 连接失败了:错误不被外抛,池里照样不留东西', async () => {
    const pool = new McpClientPool()
    const started = deferred()
    const gate = deferred()
    transport.connect.mockImplementation(async () => {
      started.resolve()
      await gate.promise
      throw new Error('handshake timeout')
    })
    const inflight = pool.ensureConnected(cfg())
    inflight.catch(() => {})
    await started.promise

    const disconnecting = pool.disconnect('a')
    gate.reject(new Error('handshake timeout'))
    await disconnecting
    expect(pool.clientsMap.size).toBe(0)
    expect(pool.connectingMap.size).toBe(0)
  })

  it('没连过、或已经断开的 server:直接返回', async () => {
    const pool = new McpClientPool()
    await expect(pool.disconnect('never')).resolves.toBeUndefined()
    const client = await pool.ensureConnected(cfg())
    await pool.disconnect('a')
    await expect(pool.disconnect('a')).resolves.toBeUndefined()
    expect(transport.disconnect).toHaveBeenCalledTimes(1)
    expect(client.connected).toBe(false)
  })

  it('断开期间有新 client 顶替进来:只移除旧的那条,新的留在池里', async () => {
    const pool = new McpClientPool()
    const old = await pool.ensureConnected(cfg())
    const gate = deferred()
    let first = true
    transport.disconnect.mockImplementation(async (client) => {
      client.connected = false
      if (client === old && first) {
        first = false
        await gate.promise
      }
    })
    const disconnecting = pool.disconnect('a')
    await tick()
    expect(old.connected).toBe(false)

    const fresh = await pool.ensureConnected(cfg())
    expect(fresh).not.toBe(old)
    gate.resolve()
    await disconnecting
    expect(pool.clientsMap.get('a')).toBe(fresh)
    expect(fresh.connected).toBe(true)
  })
})
