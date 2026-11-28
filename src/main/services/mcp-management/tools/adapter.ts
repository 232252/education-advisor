// =============================================================
// MCP tool → AgentTool 适配
//
// 职责:
//   - MCP 工具命名/标签/描述/参数/execute 适配
//   - AbortSignal 传递(支持 Agent 中断时取消 MCP 调用)
//   - 调用结果格式化为 AgentToolResult
//
// 命名规则: `mcp_<serverId>_<toolName>` (全部小写,特殊字符替换为 _),
//   与 EAA 工具(eaa_*)和内置工具(read_file 等)区分。
// 调用结果大小限制由 mcp-service.ts 的 callTool 保证(5MB)。
// =============================================================

import { createHash } from 'node:crypto'
import type { AgentTool, AgentToolResult } from '@main/services/llm-contracts'
import type { McpTool } from '@shared/types'
import type { McpCallResult } from '../../mcp/types'
import { mcpService } from '../../mcp-service'
import { sanitizeMcpArgs } from './sanitize'
import { type JsonSchema, jsonSchemaToTypebox } from './schema'

// biome-ignore lint/suspicious/noExplicitAny: 异构工具集合,TSchema 约束不兼容 unknown
export type AnyAgentTool = AgentTool<any>

/**
 * provider 侧函数名的硬上限(OpenAI / Anthropic 均为 64)。
 * batch163: MCP 工具名可能很长(serverId ≤128 + 工具原名),超限会被 provider
 * 直接 400 —— 整个 Agent 起不来(教师只看到"AI 无法启动")。这里做确定性截断。
 */
const MAX_AGENT_TOOL_NAME_LENGTH = 64

/** 工具名安全化:只保留字母数字和下划线 */
function sanitizeToolName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase()
}

/**
 * 把名字压到 provider 允许的长度内:
 * 超长时保留前缀 + `_` + 8 位内容哈希,保证确定性且不同原名不因截断而撞名。
 */
export function clampAgentToolName(name: string): string {
  if (name.length <= MAX_AGENT_TOOL_NAME_LENGTH) return name
  const hash = createHash('sha1').update(name).digest('hex').slice(0, 8)
  return `${name.slice(0, MAX_AGENT_TOOL_NAME_LENGTH - 9)}_${hash}`
}

/**
 * AgentTool 的最终名字(`mcp_<serverId>_<toolName>`,各段净化后小写,≤64)。
 * batch163: 单独导出 —— 聚合层要用**同一个**函数判断"净化后是否撞名"
 * (此前聚合层按原始 `serverId::toolName` 去重,净化后撞名会被漏掉)。
 */
export function mcpAgentToolName(serverId: string, toolName: string): string {
  return clampAgentToolName(`mcp_${sanitizeToolName(serverId)}_${sanitizeToolName(toolName)}`)
}

/**
 * 将单个 MCP 工具适配为 AgentTool
 *
 * 命名规则: `mcp_<serverId>_<toolName>` (全部小写,特殊字符替换为 _)
 * 标签: `MCP [<serverId>] <toolName>`
 * 描述: 透传 MCP server 提供的 description
 * 参数: JSON Schema → typebox
 * execute: sanitize → callTool → 格式化结果
 *
 * @param serverId MCP server ID
 * @param mcpTool MCP 工具定义(含 name/description/inputSchema)
 * @param opts.name 聚合层消解撞名后的最终工具名(错误文案同步用它)
 */
export function mcpToolToAgentTool(
  serverId: string,
  mcpTool: McpTool,
  opts?: { name?: string },
): AnyAgentTool {
  const toolName = opts?.name ?? mcpAgentToolName(serverId, mcpTool.name)
  const label = `MCP [${serverId}] ${mcpTool.name}`
  const description = mcpTool.description || `MCP server ${serverId} 提供的工具 ${mcpTool.name}`
  const parameters = jsonSchemaToTypebox(mcpTool.inputSchema as JsonSchema)

  return {
    name: toolName,
    label,
    description,
    parameters,
    execute: async (_toolCallId, params, signal?) => {
      // 1. 安全校验参数
      const rawArgs: Record<string, unknown> =
        params && typeof params === 'object' ? (params as Record<string, unknown>) : {}
      const sanitizedArgs = sanitizeMcpArgs(toolName, rawArgs, mcpTool.inputSchema)

      // 2. 调用 MCP server(支持 AbortSignal)
      let result: McpCallResult | undefined
      try {
        if (signal) {
          // 用 AbortSignal 包装调用,超时或取消时拒绝
          result = await callToolWithSignal(serverId, mcpTool.name, sanitizedArgs, signal)
        } else {
          result = await mcpService.callTool(serverId, mcpTool.name, sanitizedArgs)
        }
      } catch (err) {
        if (signal?.aborted) {
          throw new Error(`MCP 工具 ${toolName} 调用被取消`)
        }
        throw new Error(`MCP 工具 ${toolName} 调用失败: ${(err as Error).message}`)
      }

      // 3. 格式化结果为 AgentToolResult
      return formatMcpResult(toolName, result)
    },
  }
}

/**
 * 用 AbortSignal 包装 MCP 工具调用
 * 当 signal abort 时拒绝 Promise(不实际中断已发出的 JSON-RPC 请求,但释放调用方)
 */
async function callToolWithSignal(
  serverId: string,
  toolName: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<McpCallResult> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(new Error(`MCP 工具 ${toolName} 调用被取消`))
    }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    mcpService
      .callTool(serverId, toolName, args)
      .then((r) => {
        signal.removeEventListener('abort', onAbort)
        resolve(r)
      })
      .catch((err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      })
  })
}

/**
 * 将 MCP 调用结果格式化为 AgentToolResult
 */
function formatMcpResult(toolName: string, result: McpCallResult): AgentToolResult<unknown> {
  // 拼接所有 text 内容
  const textParts: string[] = []
  for (const item of result.content || []) {
    if (item.type === 'text' && item.text) {
      textParts.push(item.text)
    }
  }
  const text = textParts.join('\n') || '(空响应)'

  // isError 标记由 Agent 框架处理(此处仅返回文本)
  return {
    content: [
      {
        type: 'text' as const,
        text: result.isError
          ? `⚠️ MCP 工具 ${toolName} 返回错误:\n${text}`
          : `✅ MCP 工具 ${toolName} 执行结果:\n${text}`,
      },
    ],
    details: { serverError: result.isError === true },
  }
}
