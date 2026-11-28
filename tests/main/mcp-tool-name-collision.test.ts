// =============================================================
// batch 163 — MCP 工具名净化后碰撞（同名 AgentTool 静默互相覆盖）
//
// 缺陷:AgentTool 名 = `mcp_<sanitize(serverId)>_<sanitize(toolName)>`,
// 但聚合层去重用的却是**净化前**的 `serverId::toolName`。两组不同配置在
// 净化后可能得到同一个工具名,例如:
//   serverId "my-server" / "my_server"  → 都变成 mcp_my_server_…
//   toolName "a-b"       / "a_b"        → 都变成 …_a_b
// 结果:同一 Agent 的工具列表里出现两个同名工具 —— 部分 provider 直接 400
// (duplicate function name)导致整个 Agent 起不来;能跑的情况下模型调用同名
// 工具会被派发到其中一个,教师的"另一个工具"永远调不到且无任何提示。
//
// 契约:同一 Agent 的工具名必须唯一;碰撞按稳定顺序加 __2/__3 后缀,
// 且每个工具的 execute 必须仍指向自己原始 serverId + toolName。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// mcp-management 链路会经 sanitize/schema 间接加载 logger(其 state 在模块加载期
// 读 electron app.getPath);测试环境用桩顶掉即可,不涉及被测逻辑。
vi.mock('electron', () => ({
  app: { getPath: () => fileTmpDir(), isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))

const mocks = vi.hoisted(() => ({
  listToolsForAgent: vi.fn(),
  callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })),
}))

vi.mock('../../src/main/services/mcp-service', () => ({
  mcpService: {
    listToolsForAgent: mocks.listToolsForAgent,
    callTool: mocks.callTool,
  },
}))

import { getMcpToolsForAgent } from '../../src/main/services/mcp-management/tools/aggregate'
import { clampAgentToolName, mcpAgentToolName } from '../../src/main/services/mcp-management/tools/adapter'

const tool = (serverId: string, name: string) =>
  ({ serverId, name, description: `${serverId}/${name}`, inputSchema: { type: 'object' } }) as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe('MCP 工具名净化碰撞', () => {
  it('serverId 净化相同:两个工具必须各自拿到唯一名字', async () => {
    mocks.listToolsForAgent.mockResolvedValue([
      tool('my-server', 'foo'),
      tool('my_server', 'foo'),
    ])
    const tools = await getMcpToolsForAgent('main')
    expect(tools).toHaveLength(2)
    const names = tools.map((t) => t.name)
    expect(new Set(names).size).toBe(2)
    // 稳定的前缀语义:第一个保持原名,第二个加后缀
    expect(names[0]).toBe(mcpAgentToolName('my-server', 'foo'))
    expect(names[1]).not.toBe(names[0])
  })

  it('toolName 净化相同:同一 server 下 a-b / a_b 不撞名', async () => {
    mocks.listToolsForAgent.mockResolvedValue([tool('srv', 'a-b'), tool('srv', 'a_b')])
    const tools = await getMcpToolsForAgent('main')
    expect(new Set(tools.map((t) => t.name)).size).toBe(2)
  })

  it('碰撞工具的执行仍指向各自原始 serverId + toolName', async () => {
    mocks.listToolsForAgent.mockResolvedValue([
      tool('my-server', 'foo'),
      tool('my_server', 'foo'),
    ])
    const tools = await getMcpToolsForAgent('main')
    for (const t of tools) {
      await t.execute('call-1', {} as never, undefined)
    }
    const calls = mocks.callTool.mock.calls as unknown as Array<[string, string, unknown]>
    expect(calls.map((c) => [c[0], c[1]])).toEqual([
      ['my-server', 'foo'],
      ['my_server', 'foo'],
    ])
  })

  it('精确重复(同 serverId+toolName)仍按原去重语义只保留一个(技能级覆盖全局)', async () => {
    mocks.listToolsForAgent.mockResolvedValue([tool('srv', 'foo'), tool('srv', 'foo')])
    const tools = await getMcpToolsForAgent('main')
    expect(tools).toHaveLength(1)
  })

  it('超长工具名压到 provider 上限 64 且不因截断撞名', async () => {
    const longServer = 'x'.repeat(100)
    const longToolA = `${'a'.repeat(100)}-one`
    const longToolB = `${'a'.repeat(100)}-two`
    mocks.listToolsForAgent.mockResolvedValue([
      tool(longServer, longToolA),
      tool(longServer, longToolB),
    ])
    const tools = await getMcpToolsForAgent('main')
    for (const t of tools) expect(t.name.length).toBeLessThanOrEqual(64)
    expect(new Set(tools.map((t) => t.name)).size).toBe(2)
  })

  it('clampAgentToolName 对短名无副作用,对超长名稳定且截断冲突可区分', () => {
    expect(clampAgentToolName('mcp_a_b')).toBe('mcp_a_b')
    const a = clampAgentToolName(`${'q'.repeat(200)}A`)
    const b = clampAgentToolName(`${'q'.repeat(200)}B`)
    expect(a.length).toBe(64)
    expect(clampAgentToolName(`${'q'.repeat(200)}A`)).toBe(a) // 确定性
    expect(a).not.toBe(b)
  })
})
