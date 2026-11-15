// batch 54 — executeAgentRun 安装期 abort 失效
// 代数检查仅安装前一次;挂载/建运行时/接线期间 abortAgent 递增代数
// 被忽略,运行照常启动(停止按钮在安装窗口失效)。
// 契约: 安装后复查代数,失配跳过执行并清理资源。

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
    promptCount: 0,
    flipGenerationOnMount: false,
    currentGeneration: 1,
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))

vi.mock('../../src/main/services/dsh/agent-facade', () => ({
  createDshAgent: () => ({
    state: { tools: [], messages: [] },
    subscribe: () => () => {},
    async prompt() {
      mocks.promptCount++
    },
    waitForIdle: () => Promise.resolve(),
    async abort() {},
  }),
}))

vi.mock('../../src/main/services/dsh/tool-bridge', () => ({
  ensureActiveEaaToolBridge: async () => ({ port: 1, patchDir: '', close: async () => {} }),
  pluginProcessEnv: () => ({}),
  mountEaaAgentTools: async (opts: { label: string; tools: { name: string }[] }) => {
    mocks.mountCount++
    // 模拟安装期间用户点停止: abortAgent 递增代数
    if (mocks.flipGenerationOnMount) mocks.currentGeneration = 2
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
  createDshRuntime: () => ({
    turnEvents: async function* () {
      yield { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }
    },
    dispose: async () => {},
  }),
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
  `agent-setup-abort-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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
        id: 'abort-agent',
        name: 'Abort',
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
    isCurrentGeneration: (_id, gen) => gen === mocks.currentGeneration,
  }
}

describe('executeAgentRun — 安装期 abort 复查', () => {
  it('安装期间代数变化: 跳过执行并清理资源', async () => {
    mocks.mountCount = 0
    mocks.releaseCount = 0
    mocks.promptCount = 0
    mocks.currentGeneration = 1
    mocks.flipGenerationOnMount = true
    const deps = makeDeps()
    const exec = await executeAgentRun(
      deps,
      'abort-agent',
      'test',
      undefined,
      undefined,
      1,
      'ui',
    )
    expect(exec).toBeUndefined()
    expect(mocks.mountCount).toBe(1)
    // 契约: 安装期 abort 后不得启动运行
    expect(mocks.promptCount).toBe(0)
    // 契约: 资源清理与登记清除
    expect(mocks.releaseCount).toBe(1)
    expect(getActiveRunId('abort-agent')).toBeUndefined()
    expect(deps.running.size).toBe(0)
  })

  it('代数未变: 正常执行不受影响', async () => {
    mocks.mountCount = 0
    mocks.releaseCount = 0
    mocks.promptCount = 0
    mocks.currentGeneration = 1
    mocks.flipGenerationOnMount = false
    const deps = makeDeps()
    const exec = await executeAgentRun(
      deps,
      'abort-agent',
      'test',
      undefined,
      undefined,
      1,
      'ui',
    )
    expect(exec?.status).toBe('success')
    // 空输出会触发智能续跑,prompt 至少一次(不钉死次数)
    expect(mocks.promptCount).toBeGreaterThanOrEqual(1)
    expect(mocks.releaseCount).toBe(1)
    expect(getActiveRunId('abort-agent')).toBeUndefined()
  })
})