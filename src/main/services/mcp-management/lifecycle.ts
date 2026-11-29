// =============================================================
// MCP 生命周期管理 — 初始化/重载/连接/断开/销毁
//
// 职责:
//   - init: 加载 mcp.yaml 配置(惰性连接,不实际连 server)
//   - reloadConfig: 配置文件变更时重载(走 serializeWrite 防竞态)
//   - connectServer / disconnectServer: 手动连接/断开(IPc 调用)
//   - destroy: 清理所有连接(应用退出时调用)
//
// Feature flag: settings.mcp.enabled === false 时进入 no-op 模式
// =============================================================

import { settingsService } from '../settings-service'
import type { McpServiceContext } from './context'

/**
 * 初始化:加载 mcp.yaml 配置
 * 不实际连接 server(惰性连接,Agent 启用时才连)
 */
export async function init(ctx: McpServiceContext): Promise<void> {
  if (ctx.initialized) return

  // Feature flag 检查
  const settings = settingsService.getSettings()
  const mcpEnabled = settings?.mcp?.enabled === true
  if (!mcpEnabled) {
    console.log('[McpService] MCP feature flag disabled, entering no-op mode')
    ctx.initialized = true
    return
  }

  await ctx.configStore.loadConfig()
  ctx.initialized = true
  console.log(`[McpService] Initialized with ${ctx.configStore.configList.length} server configs`)
}

/**
 * 重新加载配置(配置文件变更时调用)。
 *
 * R1-10 / B7 修复: 走 serializeWrite,避免与并发 add/update/remove 竞态
 * (reloadConfig 直接 loadConfig 会用磁盘旧状态覆盖内存新状态)。
 */
export async function reloadConfig(ctx: McpServiceContext): Promise<void> {
  return ctx.configStore.serializeWrite(async () => {
    // 断开所有现有连接;进行中的连接由连接池按代数作废,连完后不会把旧配置的 client 插回来
    await ctx.clientPool.disconnectAll()
    ctx.configStore.resetConfig()
    ctx.initialized = false
    await init(ctx)
  })
}

/**
 * 连接指定 server(手动连接,IPC 调用)。
 *
 * R1-10 / B8 修复: 走 serializeWrite,避免与 update 的"先断开再合并"竞态
 * (否则 update 写新配置→断开旧连接之间,connect 可能读新配置连上,随后被 update 的断开杀掉)。
 */
export async function connectServer(ctx: McpServiceContext, serverId: string): Promise<void> {
  return ctx.configStore.serializeWrite(async () => {
    const serverConfig = ctx.configStore.configList.find((s) => s.id === serverId)
    if (!serverConfig) {
      throw new Error(`MCP server ${serverId} not found in config`)
    }
    await ctx.clientPool.ensureConnected(serverConfig)
  })
}

/**
 * 断开指定 server。
 * 同样走 serializeWrite,与 connect/update 的断开顺序保持一致;
 * 「等它进行中的连接结束 → 断开 → 移出」在连接池里(McpClientPool.disconnect),与改配置 / 删除共用。
 */
export async function disconnectServer(ctx: McpServiceContext, serverId: string): Promise<void> {
  return ctx.configStore.serializeWrite(() => ctx.clientPool.disconnect(serverId))
}

/**
 * 清理所有连接(应用退出时调用)
 */
export async function destroy(ctx: McpServiceContext): Promise<void> {
  console.log(`[McpService] destroy() — disconnecting ${ctx.clientPool.clientsMap.size} servers`)
  await ctx.clientPool.disconnectAll()
  ctx.configStore.resetConfig()
  ctx.initialized = false
}
