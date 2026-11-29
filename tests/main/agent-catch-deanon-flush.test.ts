// =============================================================
// batch 108 — execution catch 路径丢脱敏 carry 尾字符
// 成功路径有 streamDeanon.flush() 释放 carry 扣留尾部,catch 只
// collector.flushPendingOutput(): waitForIdle 超时/异常时 carry 尾部
// (如 "S_")从 output/DB 永久丢失。契约: catch 路径同样 flush carry。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeWindow } from './helpers/electron-ipc'

// 源码在 import 期就读 process.resourcesPath 定配置目录:先钉到本文件专属的假目录,文件跑完还原
await vi.hoisted(async () => (await import('./helpers/fake-resources')).pinFakeResourcesPath())

// batch228: electron 的 userData 在 hoisted 阶段就给成本文件专属的真实目录。agent-service 是静态 import,
// 它带进来的 cron-service 在 constructor 里就按 getPath('userData') 算文件路径 —— 此前这里是空串、
// 到 beforeAll 才赋值(晚于全部 import),cron 的三个路径一直是相对当前目录的裸文件名;现在空 userData 直接报错。
const mocks = await vi.hoisted(async () => {
  const { fileTmpDir } = await import('./helpers/temp-dir')
  const { join } = await import('node:path')
  return {
    userDataDir: join(
      fileTmpDir(),
      `agent-catch-deanon-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      'userData',
    ),
    getPath: vi.fn((n: string) => (n === 'userData' ? mocks.userDataDir : '')),
    unsubscribeFn: vi.fn(),
    // 流式还原器替身: push 扣留尾部 'S_',flush 释放
    deanonPush: vi.fn((delta: string) => delta.replace(/S_$/, '')),
    deanonFlush: vi.fn(() => 'S_'),
    updateExecution: vi.fn(() => true),
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))

vi.mock('../../src/main/services/agent/privacy-guard', () => ({
  assertPrivacyReadyForRun: () => {},
  isAutoAnonymizeEnabled: () => true,
  PrivacyGuard: {
    create: async () => ({
      mappingCount: 1,
      anonymize: (t: string) => t,
      deanonymize: (t: string) => t,
      createStreamDeanonymizer: () => ({
        push: mocks.deanonPush,
        flush: mocks.deanonFlush,
      }),
      wrapTool: (t: unknown) => t,
    }),
  },
}))

vi.mock('../../src/main/services/dsh/agent-facade', () => ({
  createDshAgent: () => ({
    state: { tools: [], messages: [] },
    subscribe: (handler: (e: unknown) => void) => {
      // 订阅即发一条以化名前缀结尾的增量(carry 扣留 'S_')
      queueMicrotask(() =>
        handler({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', delta: '回复尾部S_' },
        }),
      )
      return mocks.unsubscribeFn
    },
    async prompt() {},
    waitForIdle: () => Promise.reject(new Error('idle timed out after 100ms')),
    async abort() {},
  }),
}))

vi.mock('../../src/main/services/dsh/tool-bridge', () => ({
  ensureActiveEaaToolBridge: async () => ({ port: 1, patchDir: '', close: async () => {} }),
  pluginProcessEnv: () => ({}),
  mountEaaAgentTools: async (opts: { label: string; tools: { name: string }[] }) => ({
    serverName: `eaa-${opts.label}`,
    patchPath: '/tmp/eaa-mcp.patch.yml',
    toolNameMap: {},
    pluginEndpoints: [],
    endpoint: { url: 'http://127.0.0.1:1/mcp/x', token: 't', toolCount: 0 },
    release: async () => {},
  }),
}))

vi.mock('../../src/main/services/dsh/runtime', () => ({
  getDshRuntimeCwd: () => mocks.userDataDir,
  getDshSdkHome: () => '',
  getConfiguredDshBin: () => undefined,
  createDshRuntime: () => ({
    turnEvents: async function* () {},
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
    updateExecution: mocks.updateExecution,
  },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: vi.fn(() => 'test-key'), getSecret: vi.fn(() => '') },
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
vi.mock('../../src/main/services/skill-service', () => ({
  skillService: { listSkills: vi.fn(() => []) },
}))

import { agentService } from '../../src/main/services/agent-service'

const tmpRoot = path.dirname(mocks.userDataDir)
const userDataDir = mocks.userDataDir

beforeAll(async () => {
  Object.defineProperty(process, 'resourcesPath', {
    value: path.join(tmpRoot, 'resources'),
    configurable: true,
  })
  await fsp.mkdir(userDataDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
  vi.restoreAllMocks()
})

function injectTestAgent(id: string) {
  const agents = (agentService as unknown as { agents: Map<string, unknown> }).agents
  agents.set(id, {
    id,
    name: `Test ${id}`,
    role: 'test',
    description: 'test',
    enabled: true,
    modelTier: 'low_cost',
    schedule: [],
    capabilities: [],
    riskThresholds: undefined,
  })
  const agentStatus = (agentService as unknown as { agentStatus: Map<string, unknown> }).agentStatus
  agentStatus.set(id, 'idle')
  return () => {
    agents.delete(id)
    agentStatus.delete(id)
  }
}

describe('execution catch — 脱敏 carry 收尾', () => {
  it('waitForIdle 异常时 carry 尾部仍进 output(缺陷形态: catch 不 flush 永久丢)', async () => {
    const cleanup = injectTestAgent('catch-deanon')
    try {
      const win = makeFakeWindow()
      const execution = await agentService.runAgent('catch-deanon', '任务', win as never)
      // carry 扣留的 'S_' 必须被 flush 释放进最终输出
      expect(execution?.output ?? '').toContain('S_')
      expect(mocks.deanonFlush).toHaveBeenCalled()
    } finally {
      cleanup()
    }
  })
})
