// =============================================================
// batch 269 — MCP 生命周期(mcp-management/lifecycle)与「改配置 / 删除时的断开协调」(server-crud),
// 配真的连接池一起测(此前 lifecycle 没有用例,server-crud 的用例用的是假连接池)。
//
// 只替换传输层 / 协议层 / 设置服务;手控闸门把「连接进行到一半」钉住。照出的缺陷:
//   改配置、删除两处用 clientsMap.has(id) 判断「要不要断开」—— 正在首连的 server 还不在 clients 里,
//   整段被跳过:连完之后旧配置的 client 照样进池(改配置不生效 / 删掉的 server 还连着);
//   reloadConfig / destroy 的「全部断开」也管不到进行中的连接。
// 契约:这三条路都不许留下旧连接。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpServerConfig } from '@shared/types'

import type { McpServiceContext } from '../../src/main/services/mcp-management/context'
import type { MCPClient } from '../../src/main/services/mcp/types'

const world = vi.hoisted(() => ({
  mcpEnabled: true,
  connect: vi.fn<(client: MCPClient, server: McpServerConfig) => Promise<void>>(),
  disconnect: vi.fn<(client: MCPClient) => Promise<void>>(),
  listTools: vi.fn<() => Promise<unknown[]>>(),
}))

vi.mock('../../src/main/services/mcp/connection', () => ({
  connectTransport: world.connect,
  disconnectClient: world.disconnect,
}))
vi.mock('../../src/main/services/mcp/protocol', () => ({
  requestListTools: world.listTools,
  callToolInternal: vi.fn(),
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ mcp: { enabled: world.mcpEnabled } }) },
}))

import { McpClientPool } from '../../src/main/services/mcp/pool'
import {
  connectServer,
  destroy,
  disconnectServer,
  init,
  reloadConfig,
} from '../../src/main/services/mcp-management/lifecycle'
import { removeServer, updateServer } from '../../src/main/services/mcp-management/server-crud'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

/** 只让微任务跑几轮,不碰定时器(慢调度器下也稳定) */
async function tick(rounds = 6) {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

function cfg(p: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: 'srv1',
    name: 'S1',
    enabled: true,
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'old'],
    source: 'user',
    ...p,
  }
}

function makeCtx(servers: McpServerConfig[]) {
  const pool = new McpClientPool()
  const userServers = [...servers]
  const loadConfig = vi.fn(async () => {})
  const resetConfig = vi.fn()
  const ctx = {
    configStore: {
      configList: servers,
      readUserConfig: vi.fn(async () => [...userServers]),
      writeUserConfig: vi.fn(async (list: McpServerConfig[]) => {
        userServers.splice(0, userServers.length, ...list)
      }),
      loadConfigFile: vi.fn(async () => []),
      serializeWrite: vi.fn((fn: () => Promise<unknown>) => fn()),
      resetConfig,
      loadConfig,
    },
    clientPool: pool,
    configPath: '/fake/mcp.yaml',
    initialized: true,
  } as unknown as McpServiceContext
  return { ctx, pool, loadConfig, resetConfig }
}

beforeEach(() => {
  vi.clearAllMocks()
  world.mcpEnabled = true
  world.connect.mockImplementation(async (client) => {
    client.connected = true
  })
  world.disconnect.mockImplementation(async (client) => {
    client.connected = false
  })
  world.listTools.mockImplementation(async () => [{ name: 't1' }])
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('init', () => {
  it('开关关着:进 no-op,不读配置', async () => {
    world.mcpEnabled = false
    const { ctx, loadConfig } = makeCtx([])
    ctx.initialized = false
    await init(ctx)
    expect(ctx.initialized).toBe(true)
    expect(loadConfig).not.toHaveBeenCalled()
  })

  it('开关开着:读一次配置;重复调用不再读', async () => {
    const { ctx, loadConfig } = makeCtx([cfg()])
    ctx.initialized = false
    await init(ctx)
    await init(ctx)
    expect(ctx.initialized).toBe(true)
    expect(loadConfig).toHaveBeenCalledTimes(1)
  })
})

describe('connectServer / disconnectServer', () => {
  it('connectServer:配置里没有的 server 报错;有的话连上', async () => {
    const { ctx, pool } = makeCtx([cfg()])
    await expect(connectServer(ctx, 'nope')).rejects.toThrow(/not found in config/)
    await connectServer(ctx, 'srv1')
    expect(pool.clientsMap.get('srv1')?.connected).toBe(true)
    expect(ctx.configStore.serializeWrite).toHaveBeenCalledTimes(2)
  })

  it('disconnectServer:正在连接(还没进池)的 server 等连完再断开并移出', async () => {
    const { ctx, pool } = makeCtx([cfg()])
    const started = deferred()
    const gate = deferred()
    world.connect.mockImplementation(async (client) => {
      started.resolve()
      await gate.promise
      client.connected = true
    })
    const inflight = connectServer(ctx, 'srv1')
    await started.promise
    expect(pool.clientsMap.has('srv1')).toBe(false)

    const disconnecting = disconnectServer(ctx, 'srv1')
    await tick()
    expect(world.disconnect).not.toHaveBeenCalled()

    gate.resolve()
    await inflight
    await disconnecting
    expect(pool.clientsMap.has('srv1')).toBe(false)
    expect(world.disconnect).toHaveBeenCalledTimes(1)
  })
})

describe('reloadConfig / destroy', () => {
  it('reloadConfig:重载时还在连接中的 server,连完后不进池,旧连接被收掉', async () => {
    const { ctx, pool, loadConfig } = makeCtx([cfg()])
    const started = deferred()
    const gate = deferred()
    world.connect.mockImplementation(async (client) => {
      started.resolve()
      await gate.promise
      client.connected = true
    })
    const inflight = pool.ensureConnected(ctx.configStore.configList[0])
    inflight.catch(() => {})
    await started.promise

    const reloading = reloadConfig(ctx)
    await tick()
    gate.resolve()
    await reloading
    await inflight.catch(() => {})

    expect(pool.clientsMap.has('srv1')).toBe(false)
    expect(world.disconnect).toHaveBeenCalledTimes(1)
    expect(loadConfig).toHaveBeenCalledTimes(1)
    expect(ctx.initialized).toBe(true)
  })

  it('destroy:断开全部;进行中的连接同样作废', async () => {
    const { ctx, pool } = makeCtx([cfg({ id: 'idle' }), cfg({ id: 'busy' })])
    await connectServer(ctx, 'idle')
    const started = deferred()
    const gate = deferred()
    world.connect.mockImplementation(async (client) => {
      started.resolve()
      await gate.promise
      client.connected = true
    })
    const inflight = connectServer(ctx, 'busy')
    inflight.catch(() => {})
    await started.promise

    const destroying = destroy(ctx)
    await tick()
    gate.resolve()
    await destroying
    await inflight.catch(() => {})

    expect(pool.clientsMap.size).toBe(0)
    expect(world.disconnect).toHaveBeenCalledTimes(2)
    expect(ctx.initialized).toBe(false)
  })
})

describe('改配置 / 删除时的断开协调', () => {
  it('updateServer:server 还在首连(尚未进池)时改配置 —— 等它连完再断开,旧配置的连接不留在池里', async () => {
    const { ctx, pool } = makeCtx([cfg()])
    const started = deferred()
    const gate = deferred()
    world.connect.mockImplementation(async (client) => {
      started.resolve()
      await gate.promise
      client.connected = true
    })
    const inflight = pool.ensureConnected(ctx.configStore.configList[0])
    inflight.catch(() => {})
    await started.promise
    expect(pool.clientsMap.has('srv1')).toBe(false)

    const updating = updateServer(ctx, 'srv1', { args: ['-y', 'new'] })
    await tick()
    gate.resolve()
    await updating
    await inflight.catch(() => {})

    expect(pool.clientsMap.has('srv1')).toBe(false)
    expect(world.disconnect).toHaveBeenCalledTimes(1)
    expect(ctx.configStore.configList[0].args).toEqual(['-y', 'new'])
  })

  it('removeServer:server 还在首连时删除 —— 删完后连接被收掉', async () => {
    const { ctx, pool } = makeCtx([cfg()])
    const started = deferred()
    const gate = deferred()
    world.connect.mockImplementation(async (client) => {
      started.resolve()
      await gate.promise
      client.connected = true
    })
    const inflight = pool.ensureConnected(ctx.configStore.configList[0])
    inflight.catch(() => {})
    await started.promise

    const removing = removeServer(ctx, 'srv1')
    await tick()
    gate.resolve()
    await removing
    await inflight.catch(() => {})

    expect(pool.clientsMap.has('srv1')).toBe(false)
    expect(world.disconnect).toHaveBeenCalledTimes(1)
    expect(ctx.configStore.configList).toHaveLength(0)
  })

  it('已经连上的 server:改配置 / 删除后同样不留连接', async () => {
    const { ctx, pool } = makeCtx([cfg({ id: 'a' }), cfg({ id: 'b' })])
    await connectServer(ctx, 'a')
    await connectServer(ctx, 'b')

    await updateServer(ctx, 'a', { args: ['-y', 'new'] })
    await removeServer(ctx, 'b')

    expect(pool.clientsMap.size).toBe(0)
    expect(world.disconnect).toHaveBeenCalledTimes(2)
  })
})
