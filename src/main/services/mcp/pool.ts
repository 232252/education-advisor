// =============================================================
// MCP 连接池 — 类骨架: clients/connecting Map 管理 + 连接编排 + 断开
// 从 mcp-client-pool.ts 拆出。逻辑零修改(逐行对照搬迁)。
//
// 职责边界(其余已拆至同目录):
//   - mcp/pool.ts       本文件: clients Map<serverId, MCPClient> + connecting 互斥锁
//                       + ensureConnected/disconnectAll 连接编排
//   - mcp/connection.ts 单连接生命周期(stdio/sse/ws 传输 + initialize 握手 + 断开清理)
//   - mcp/protocol.ts   JSON-RPC 协议(sendJsonRpc/handleJsonRpcMessage/requestListTools/callToolInternal)
//   - mcp/spawn-env.ts  buildSpawnEnv/resolveSpawnCommand spawn 辅助
//   - 不碰配置(那是 McpConfigStore 的职责)
//
// 历史修复标记全部保留: R1-3/B1(互斥锁)、R5-1/泄漏#2(失败清理)、
// 泄漏#3(disconnectAll → 连接代数:全部断开时进行中的连接一并作废)。
// 移除条目只有一条路:disconnect / disconnectAll(clientsMap 是只读视图)。
// =============================================================

import type { McpServerConfig } from '@shared/types'
import { connectTransport, disconnectClient } from './connection'
import { callToolInternal, requestListTools } from './protocol'
import type { MCPClient } from './types'

export class McpClientPool {
  private clients: Map<string, MCPClient> = new Map()
  /**
   * 每个 serverId 的"正在连接"互斥锁(R1-3 / B1 修复)。
   * 并发 ensureConnected 同一 server 时,后续调用方复用同一个进行中的连接 Promise,
   * 避免产生重复子进程 / 孤儿进程。
   */
  private connecting: Map<string, Promise<MCPClient>> = new Map()
  /**
   * 连接代数:每次「全部断开」(reloadConfig / destroy)加一。
   * 进行中的连接带着发起时的代数;连完一看代数变了,说明配置已经重载 / 连接池被整体断开,
   * 手里这个 client 用的是旧配置 —— 自己收尾、不进池、向调用方报错。
   * (只清 connecting 这个 Map 拦不住 doConnect:它的 Promise 照样会 resolve 并把 client 插回来。)
   */
  private generation = 0

  /** 暴露 clients 给协调器(listServers 读连接状态) */
  get clientsMap(): ReadonlyMap<string, MCPClient> {
    return this.clients
  }

  /** 暴露 connecting(诊断 / 测试用:哪些 server 正在连接) */
  get connectingMap(): ReadonlyMap<string, Promise<MCPClient>> {
    return this.connecting
  }

  /**
   * 确保 server 已连接(惰性连接)。
   *
   * R1-3 / B1 修复: 用 per-serverId 互斥锁串行化连接。
   * 并发调用同一 server 时,第二个调用方会 await 同一个进行中的连接 Promise,
   * 而不是各自走 check→disconnect→connect 流程(否则会产生重复子进程、孤儿进程)。
   */
  async ensureConnected(server: McpServerConfig): Promise<MCPClient> {
    // 已连接:直接复用
    const existing = this.clients.get(server.id)
    if (existing?.connected) return existing

    // 已有进行中的连接:复用同一 Promise(关键: 防并发重复 spawn)
    const inflight = this.connecting.get(server.id)
    if (inflight) return inflight

    // 发起新连接,把 Promise 缓存,无论成功失败都清理
    const generation = this.generation
    const p = this.doConnect(server, generation).finally(() => {
      // 只清自己这把锁:期间若被 disconnectAll 清过、又有新一轮连接,别误删别人的
      if (this.connecting.get(server.id) === p) this.connecting.delete(server.id)
    })
    this.connecting.set(server.id, p)
    return p
  }

  /** ensureConnected 的实际连接实现(由 ensureConnected 保证单线程进入) */
  private async doConnect(server: McpServerConfig, generation: number): Promise<MCPClient> {
    const existing = this.clients.get(server.id)
    if (existing?.connected) return existing
    if (existing) await disconnectClient(existing)

    const client: MCPClient = {
      serverId: server.id,
      config: server,
      connected: false,
      tools: [],
      requestId: 1,
      pending: new Map(),
    }

    // R5-1 / 泄漏 #2 修复: connectTransport 可能在 spawn/ws.open 之后再失败
    // (initialize 握手超时/错误/transport closed)。此时 client.childProcess/ws 已存在,
    // 但 client 还没进 this.clients,disconnectAll 看不到 → 子进程/ws 泄漏。
    // 这里用 try/catch 包裹,失败时主动 disconnectClient 清理已持有的 transport 资源。
    try {
      await connectTransport(client, server)
    } catch (err) {
      // 清理已 spawn 的子进程 / 已打开的 ws,避免泄漏
      try {
        await disconnectClient(client)
      } catch {
        // 清理失败不掩盖原始连接错误
      }
      throw err
    }
    // 连接期间配置被重载 / 连接池被整体断开:这个 client 用的是旧配置,不能插回池里。
    // 先清掉已持有的传输(子进程 / ws),再向调用方报错 —— 下一次调用会按新配置重连。
    if (generation !== this.generation) {
      try {
        await disconnectClient(client)
      } catch {
        // 清理失败不掩盖「连接已作废」
      }
      throw new Error(
        `MCP server ${server.id} connection superseded: config was reloaded while connecting`,
      )
    }
    this.clients.set(server.id, client)

    // 连接成功后列出工具
    try {
      const tools = await requestListTools(client)
      client.tools = tools
      console.log(`[McpService] Server ${server.id} connected, ${tools.length} tools available`)
    } catch (err) {
      console.warn(`[McpService] Server ${server.id} connected but listTools failed:`, err)
      client.lastError = `listTools failed: ${(err as Error).message}`
    }

    return client
  }

  /**
   * 内部工具调用实现 — 委托 mcp/protocol.ts
   */
  async callToolInternal(client: MCPClient, toolName: string, args: Record<string, unknown>) {
    return callToolInternal(client, toolName, args)
  }

  /**
   * 断开指定 server:先等它进行中的连接结束(成功、失败都等),再断开并移出。
   * 手动断开、改配置、删除三处共用。「正在连接」的 server 还不在 clients 里 ——
   * 只看 clients 会把它漏掉:连完之后旧配置的 client 照样进池。
   */
  async disconnect(serverId: string): Promise<void> {
    const inflight = this.connecting.get(serverId)
    if (inflight) {
      try {
        await inflight
      } catch {
        // 连接失败也继续清理下面已有的条目
      }
    }
    const client = this.clients.get(serverId)
    if (!client) return
    await disconnectClient(client)
    // 断开期间若有新 client 顶替进来(惰性重连),只移除旧的那条
    if (this.clients.get(serverId) === client) this.clients.delete(serverId)
  }

  /**
   * 断开所有连接。进行中的连接一并作废(见 generation):锁当场放下,它们连完后自己收尾、不进池。
   */
  async disconnectAll(): Promise<void> {
    this.generation += 1
    this.connecting.clear()
    const snapshot = [...this.clients]
    await Promise.allSettled(snapshot.map(([, client]) => disconnectClient(client)))
    // 只移除刚才断开的那几条:等待期间新一代连进来的 client 不动(清空整个 Map 会让它失联、再也断不掉)
    for (const [serverId, client] of snapshot) {
      if (this.clients.get(serverId) === client) this.clients.delete(serverId)
    }
  }
}
