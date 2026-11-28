// =============================================================
// 按 Agent 聚合 MCP 工具
//
// 获取指定 Agent 可用的所有 MCP 工具(已适配为 AgentTool)。
// 三层配置合并优先级:技能级 > Agent 级 > 全局
// 详见 mcp-service.ts 的 listToolsForAgent()
//
// 本目录(mcp-management/tools/)的安全设计(M19 随实现从 services/mcp-tools.ts 迁入):
//   - schema.ts    JSON Schema → typebox 转换
//   - sanitize.ts  参数安全校验(validateFilePath / sanitizeArg)
//   - adapter.ts   MCP tool → AgentTool 适配 + AbortSignal + 结果格式化
//   - aggregate.ts 按 Agent 聚合工具(三层配置合并,本文件)
//
// 安全设计:
//   - 路径参数(名称含 path/file/dir)强制走 validateFilePath(只挡 `..` 段;凭据/应用私有数据的读保护见 `files/security.ts` 的 `assertReadableTarget`)
//   - 所有字符串参数走 sanitizeArg(控制字符/shell 元字符/ -- 前缀过滤)
//   - 工具名前缀 mcp_<serverId>_,与 EAA 工具(eaa_*)和内置工具(read_file 等)区分
//   - 调用结果大小限制由 mcp-service.ts 的 callTool 保证(5MB)
// =============================================================

import type { McpServerConfig } from '@shared/types'
import { mcpService } from '../../mcp-service'
import {
  type AnyAgentTool,
  clampAgentToolName,
  mcpAgentToolName,
  mcpToolToAgentTool,
} from './adapter'

/**
 * 获取指定 Agent 可用的所有 MCP 工具(已适配为 AgentTool)
 *
 * 三层配置合并优先级:技能级 > Agent 级 > 全局
 * 详见 mcp-service.ts 的 listToolsForAgent()
 *
 * @param agentId Agent ID
 * @param agentMcpServers Agent 级启用的全局 MCP server ID 列表
 * @param skillMcpServers 技能级临时 MCP server 配置(激活时加载,结束时清理)
 * @returns AgentTool<any>[] 可能为空数组(MCP 未启用或无配置时)
 */
export async function getMcpToolsForAgent(
  agentId: string,
  agentMcpServers?: string[],
  skillMcpServers?: McpServerConfig[],
): Promise<AnyAgentTool[]> {
  try {
    const mcpTools = await mcpService.listToolsForAgent(agentId, agentMcpServers, skillMcpServers)
    if (mcpTools.length === 0) return []

    // 适配为 AgentTool。
    // 两层去重(batch163):
    //  1) 原始 `serverId::toolName` 精确重复 → 丢弃后者(技能级覆盖全局的同名工具);
    //  2) **净化后**的最终工具名仍需唯一 —— 不同配置可能净化成同一个名字
    //     (my-server / my_server, a-b / a_b),同名工具会让部分 provider 直接
    //     400(duplicate function name)、或让模型调用被派发到另一个工具。
    //     碰撞时按稳定顺序加 __2/__3 后缀,并保留各自原始 serverId/toolName
    //     供 execute 调用(见下面的 nameOverride)。
    const seenRaw = new Set<string>()
    const usedName = new Set<string>()
    const agentTools: AnyAgentTool[] = []
    for (const mcpTool of mcpTools) {
      const rawKey = `${mcpTool.serverId}::${mcpTool.name}`
      if (seenRaw.has(rawKey)) continue
      seenRaw.add(rawKey)

      const baseName = mcpAgentToolName(mcpTool.serverId, mcpTool.name)
      let finalName = baseName
      let suffix = 2
      while (usedName.has(finalName)) {
        // 加后缀后再压长度 —— 原名已顶到 64 时 "__2" 会超限被 provider 拒
        finalName = clampAgentToolName(`${baseName}__${suffix}`)
        suffix += 1
      }
      if (finalName !== baseName) {
        console.warn(
          `[mcp-tools] 工具名净化后撞名,已改名为 ${finalName}` +
            `(原始 ${mcpTool.serverId}::${mcpTool.name} → ${baseName})`,
        )
      }
      usedName.add(finalName)
      agentTools.push(
        mcpToolToAgentTool(mcpTool.serverId, mcpTool, {
          ...(finalName !== baseName ? { name: finalName } : {}),
        }),
      )
    }
    return agentTools
  } catch (err) {
    console.warn(`[mcp-tools] Failed to load MCP tools for agent ${agentId}:`, err)
    return []
  }
}
