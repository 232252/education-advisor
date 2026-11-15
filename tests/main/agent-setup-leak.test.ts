// =============================================================
// batch 50 — executeAgentRun 安装期(挂载后 try 前)抛错泄漏
// mountEaaAgentTools 之后、try 块之前的 setup(createDshRuntime 等)
// 抛错时 finally 不执行 → MCP 端点不释放、runId/source 登记不清、
// 运行登记残留。契约: 安装期失败同样走清理,资源不跨运行残留。
// =============================================================

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const mocks = vi.hoisted(() => {
  if (!process.resourcesPath) {
    Object.defineProperty(process, 'resourcesPath', {
      value: require('node:path').join(require('node:os').tmpdir(), 'fake-resources'),
      configurable: true,
    })
  }
  return {
    userDataDir: '',
    getPath: vi.fn((n: string) => (n === 'userData' ? mocks.userDataDir : '')),
    mountCount: 0,
    releaseCount: 0,
    runtimeThrow: false,
    unsubscribeCount: 0,
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))

vi.mock('../../src/main/services/dsh/agent-facade', () => ({
  createDshAgent: () => ({
    state: { tools: [], messages: [] },
    subscribe: () => () => {
      mocks.unsubscribeCount++
    },
    async prompt() {},
    waitForIdle: () => Promise.resolve(),
    async abort() {},
  }),
}))

vi.mock('../../src/main/services/dsh/tool-bridge', () => ({
  ensureActiveEaaToolBridge: async () => ({ port: 1, patchDir: '', close: async () => {} }),
  pluginProcessEnv: () => ({}),
  mountEaaAgentTools: async (opts: { label: string; tools: { name: string }[] }) => {
    mocks.mountCount++
    return {
      serverName: `eaa-${opts.label}`,
      patchPath: `/tmp/eaa-mcp-${opts.label}.cordis.patch.yml`,
      toolNameMap: {},
      pluginEndpoints: [],
      endpoint: { url: 'http://127.0.0.1:1/mcp/x', token: 't', toolCount: 0 },
      release: async () => {
        mocks.releaseCount++
      },
    }
  },
}))

vi.mock('../../src/main/services/dsh/runtime', () => ({
  getDshRuntimeCwd: () => mocks.userDataDir,
  getDshSdkHome: () => '',
  getConfiguredDshBin: () => undefined,
  createDshRuntime: () => {
    if (mocks.runtimeThrow) throw new Error('runtime build failed (injected)')
    return {
      turnEvents: async function* () {
        yield { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }
      },
      dispose: async () => {},
    }
  },
}))

vi.mock('@earendil-works/pi-ai/compat', () => ({
  getEnvApiKey: vi.fn(() => 'test-key'),
  streamSimple: vi.fn(),
  getModel: vi.fn(() => ({
    id: 'test-model',
    name: 'Test',
    api: 'openai-completions',
    provider: 'test-provider',
    baseUrl: '',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32000,
    maxTokens: 4096,
  })),
  getModels: vi.fn(() => []),
  getProviders: vi.fn(() => ['test-provider']),
}))

vi.mock('../../src/main/services/db-service', () => ({
  dbService: {
    recordExecutionStart: vi.fn(() => 1),
    updateExecution: vi.fn(() => true),
  },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: vi.fn(() => ({
      models: {
        defaultProvider: 'test-provider',
        defaultModel: 'test-model',
        customModels: {},
        agentRuntime: 'dsh',
      },
      general: { agentTimeoutMins: 5 },
      chat: {
        thinkingLevel: 'medium',
        steeringMode: 'all',
        followUpMode: 'all',
        showImages: true,
        compaction: { enabled: false, reserveTokens: 8000, keepRecentTokens: 16000 },
      },
    })),
  },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: vi.fn(() => 'test-key'), getSecret: vi.fn(() => '') },
}))

import { executeAgentRun } from '../../src/main/services/agent/execution'
import { getActiveRunId } from '../../src/main/services/agent/status-tracking'
import type { AgentExecutionDeps } from '../../src/main/services/agent/types'

const tmpRoot = path.join(
  os.tmpdir(),
  `agent-setup-leak-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)
const userDataDir = path.join(tmpRoot, 'userData')

beforeAll(async () => {
  mocks.userDataDir = userDataDir
  await fsp.mkdir(userDataDir, { recursive: true })
})
afterAll(async () => {
  try {
    await fsp.rm(tmpRoot, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
  vi.restoreAllMocks()
})

function makeDeps(): AgentExecutionDeps & { running: Map<string, unknown> } {
  const running = new Map<string, unknown>()
  return {
    running,
    getConfig: () =>
      ({
        id: 'leak-agent',
        name: 'Leak',
        role: 'test',
        description: 'test',
        enabled: true,
        modelTier: 'low_cost',
        schedule: [],
        capabilities: [],
      }) as never,
    setStatus: vi.fn(),
    setRunning: (id, r) => running.set(id, r),
    deleteRunning: (id) => running.delete(id),
    appendExecution: vi.fn(),
    getSoulContent: () => '',
    getRulesContent: () => '',
    getSharedRulesContent: () => '',
    getProjectContextContent: () => '',
    buildSkillsSection: () => '',
    buildAgentTools: async () => [],
    isCurrentGeneration: () => true,
  }
}

describe('executeAgentRun — 安装期抛错清理', () => {
  it('挂载后 createDshRuntime 抛错: 释放 MCP 端点并清除运行登记', async () => {
    mocks.mountCount = 0
    mocks.releaseCount = 0
    mocks.runtimeThrow = true
    const deps = makeDeps()
    await expect(
      executeAgentRun(deps, 'leak-agent', 'test', undefined, undefined, undefined, 'ui'),
    ).rejects.toThrow(/runtime build failed/)
    // 挂载确实发生过(缺陷窗口存在)
    expect(mocks.mountCount).toBe(1)
    // 契约: 安装期失败必须释放端点(原 finally 不执行 → 泄漏)
    expect(mocks.releaseCount).toBe(1)
    // 契约: runId 登记必须清除(原泄漏致后续渠道流式过滤错乱)
    expect(getActiveRunId('leak-agent')).toBeUndefined()
    expect(deps.running.size).toBe(0)
  })

  it('正常路径不受影响: 挂载释放一次且运行登记清空', async () => {
    mocks.mountCount = 0
    mocks.releaseCount = 0
    mocks.runtimeThrow = false
    const deps = makeDeps()
    const exec = await executeAgentRun(
      deps,
      'leak-agent',
      'test',
      undefined,
      undefined,
      undefined,
      'ui',
    )
    expect(exec?.status).toBe('success')
    expect(mocks.releaseCount).toBe(1)
    expect(getActiveRunId('leak-agent')).toBeUndefined()
    expect(deps.running.size).toBe(0)
  })
})