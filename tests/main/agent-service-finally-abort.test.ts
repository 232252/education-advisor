// =============================================================
// Agent Service — finally 块 abort controller 回归测试
// 修复: finally 块中调用 abortController.abort(),确保 agent
// 异常退出(如 waitForIdle 超时)后不再继续消耗 API token
// =============================================================

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeWindow } from './helpers/electron-ipc'
import fsp from 'node:fs/promises'
import path from 'node:path'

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
      `agent-finally-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      'userData',
    ),
    getPath: vi.fn((n: string) => (n === 'userData' ? mocks.userDataDir : '')),
    abortCallCount: 0,
    unsubscribeFn: vi.fn(),
    // M15: 可注入的 agent 超时(分钟),execution.ts 每次运行时读取
    agentTimeoutMins: 5,
    // 后端切换断言用：记录两条构造路径各被走了几次
    // 默认显式钉 pi：本文件的 finally/超时用例覆盖 pi 运行时内核（dsh 见 src/main/services/dsh/__tests__）
    agentRuntime: 'dsh' as 'pi' | 'dsh' | undefined,
    piAgentCtorCount: 0,
    facadeCtorCount: 0,
    facadeAbortCount: 0,
    facadeInit: null as unknown,
    mountCount: 0,
    releaseCount: 0,
    lastMount: null as unknown,
    dshRuntimeOpts: null as unknown,
    dshRuntimeBuilt: 0,
    thinkingLevel: 'medium' as
      | 'off'
      | 'minimal'
      | 'low'
      | 'medium'
      | 'high'
      | 'xhigh'
      | 'max',
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))


// dsh 替身：记录构造入参与 abort，行为沿用 agentMockState，便于断言走了哪条后端
vi.mock('../../src/main/services/dsh/agent-facade', () => ({
  createDshAgent: (init: unknown) => {
    mocks.facadeCtorCount++
    mocks.facadeInit = init
    return {
      state: { tools: [], messages: [] },
      subscribe: () => mocks.unsubscribeFn,
      async prompt() {
        return agentMockState.promptImpl()
      },
      waitForIdle: () => agentMockState.waitForIdleImpl(),
      async abort() {
        mocks.facadeAbortCount++
      },
    }
  },
}))

// 工具桥与子进程入口：不 mock 会牵进真实 http 服务端，并往 cwd 写 patch 文件
vi.mock('../../src/main/services/dsh/tool-bridge', () => ({
  ensureActiveEaaToolBridge: async () => ({ port: 1, patchDir: '', close: async () => {} }),
  pluginProcessEnv: () => ({}),
  mountEaaAgentTools: async (opts: { label: string; tools: { name: string }[] }) => {
    mocks.mountCount++
    mocks.lastMount = opts
    return {
      serverName: `eaa-${opts.label}-${mocks.mountCount}`,
      patchPath: `/tmp/eaa-mcp-eaa-${opts.label}-${mocks.mountCount}.cordis.patch.yml`,
      toolNameMap: Object.fromEntries(
        opts.tools.map((t) => [t.name, `mcp__eaa-${opts.label}-${mocks.mountCount}__${t.name}`]),
      ),
      pluginEndpoints: [],
      endpoint: { url: 'http://127.0.0.1:1/mcp/x', token: 't', toolCount: opts.tools.length },
      release: async () => {
        mocks.releaseCount++
      },
    }
  },
}))

vi.mock('../../src/main/services/dsh/runtime', () => ({
  getDshRuntimeCwd: () => mocks.userDataDir,
  // 技能目录/角色说明挂载会读 sdk home；空串走兜底分支（与未配置真实环境一致）
  getDshSdkHome: () => '',
  getConfiguredDshBin: () => undefined,
  createDshRuntime: (opts: unknown) => {
    mocks.dshRuntimeBuilt++
    mocks.dshRuntimeOpts = opts
    return {
      turnEvents: async function* () {
        yield { type: 'assistant/message', data: { turn: 1, step: 1, stream: [{ type: 'text-chunks', texts: ['ok'] }], usage: { inputTokens: 3, outputTokens: 1 } } }
        yield { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }
      },
      dispose: async () => {},
    }
  },
}))
// Agent mock: waitForIdle/prompt 可动态修改
const agentMockState = {
  waitForIdleImpl: (): Promise<void> => Promise.resolve(),
  promptImpl: (): Promise<void> => Promise.resolve(),
}

// @earendil-works/pi-agent-core removed — always dsh now

vi.mock('@earendil-works/pi-ai/compat', () => ({
  getEnvApiKey: vi.fn(() => 'test-key'),
  streamSimple: vi.fn(),
  // 推理模型：下面的用例要断言「界面选的档位随 initialize 定死进子进程」；
  // 不推理的模型 dsh 只认 off，应用不会给它带档位（见 route-names.ts）。
  getModel: vi.fn(() => ({
    id: 'test-model',
    name: 'Test',
    api: 'openai-completions',
    provider: 'test-provider',
    baseUrl: '',
    reasoning: true,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32000,
    maxTokens: 4096,
  })),
  getModels: vi.fn(() => [
    {
      id: 'test-model',
      name: 'Test',
      api: 'openai-completions',
      provider: 'test-provider',
      baseUrl: '',
      reasoning: true,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32000,
      maxTokens: 4096,
    },
  ]),
  getProviders: vi.fn(() => ['test-provider']),
}))

vi.mock('./compaction-helper', () => ({ compactAgentMessages: vi.fn() }))
vi.mock('./cron-service', () => ({
  cronService: {
    setAgentRunner: vi.fn(),
    syncAgentSchedules: vi.fn(() => new Map()),
    getNextRunAt: vi.fn(() => undefined),
  },
}))
// 注意: mock 路径必须是测试文件到真实模块的相对路径。
// 此前写成 './db-service'(测试文件同级,不存在)——vitest 静默不拦截,
// 实际加载的是真实 db-service(M15 测试断言落库状态时才发现)。
vi.mock('../../src/main/services/db-service', () => ({
  dbService: {
    recordExecutionStart: vi.fn(() => 1),
    updateExecution: vi.fn(() => true),
  },
}))
vi.mock('./eaa-tools', () => ({ getToolsByCapability: vi.fn(() => []) }))
vi.mock('./file-tools', () => ({ allFileTools: [] }))
vi.mock('./keystore-service', () => ({
  keystoreService: {
    getApiKey: vi.fn(() => 'test-key'),
    getSecret: vi.fn(() => ''),
  },
}))
// 同上: mock 路径修正为到真实模块的相对路径(M15 需注入 agentTimeoutMins)
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: vi.fn(() => ({
      models: {
        defaultProvider: 'test-provider',
        defaultModel: 'test-model',
        customModels: {},
        agentRuntime: mocks.agentRuntime,
      },
      // M15: execution.ts 读取 general.agentTimeoutMins 作为 waitForIdle 超时
      general: {
        agentTimeoutMins: mocks.agentTimeoutMins,
      },
      chat: {
        thinkingLevel: mocks.thinkingLevel,
        steeringMode: 'all',
        followUpMode: 'all',
        showImages: true,
        compaction: {
          enabled: false,
          reserveTokens: 8000,
          keepRecentTokens: 16000,
        },
      },
    })),
  },
}))
vi.mock('./skill-service', () => ({
  skillService: { listSkills: vi.fn(() => []) },
}))
vi.mock('./utility-tools', () => ({ allUtilityTools: [] }))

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
  try {
    await fsp.rm(tmpRoot, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
  vi.restoreAllMocks()
})

/** 注入测试 agent 配置 */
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
  const agentStatus = (agentService as unknown as { agentStatus: Map<string, unknown> })
    .agentStatus
  agentStatus.set(id, 'idle')
  return () => {
    agents.delete(id)
    agentStatus.delete(id)
  }
}

describe('AgentService finally 块 abort', () => {
  it('agent.prompt() 抛错时 finally 块应调用 abort', async () => {
    mocks.abortCallCount = 0
    // 设置 prompt 抛错
    agentMockState.promptImpl = () => Promise.reject(new Error('LLM API error'))
    agentMockState.waitForIdleImpl = () => Promise.resolve()

    const cleanup = injectTestAgent('test-prompt-error')
    const fakeWin = makeFakeWindow()

    // runAgent 不 rethrow(catch 块吞掉错误),所以应正常 resolve
    await agentService.runAgent('test-prompt-error', 'test', fakeWin as never)

    // finally 块应调用了 abort (dsh facade)
    expect(mocks.facadeAbortCount).toBeGreaterThanOrEqual(1)

    // 恢复
    agentMockState.promptImpl = () => Promise.resolve()
    cleanup()
  })

  it('agent 正常完成后 finally 块也应调用 abort', async () => {
    mocks.abortCallCount = 0
    agentMockState.promptImpl = () => Promise.resolve()
    agentMockState.waitForIdleImpl = () => Promise.resolve()

    const cleanup = injectTestAgent('test-normal-complete')
    const fakeWin = makeFakeWindow()

    await agentService.runAgent('test-normal-complete', 'test', fakeWin as never)

    // 正常完成后 finally 也应调用 abort
    expect(mocks.facadeAbortCount).toBeGreaterThanOrEqual(1)

    cleanup()
  })

  it('连续运行两次同一 agent,第二次应正常启动', async () => {
    mocks.abortCallCount = 0
    agentMockState.promptImpl = () => Promise.resolve()
    agentMockState.waitForIdleImpl = () => Promise.resolve()

    const cleanup = injectTestAgent('test-double-run')
    const fakeWin = makeFakeWindow()

    // 第一次运行
    await agentService.runAgent('test-double-run', 'first', fakeWin as never)
    expect(mocks.facadeAbortCount).toBeGreaterThanOrEqual(1)

    // 第二次运行应正常(finally 已清理 runningAgents)
    mocks.facadeAbortCount = 0
    await agentService.runAgent('test-double-run', 'second', fakeWin as never)
    expect(mocks.facadeAbortCount).toBeGreaterThanOrEqual(1)

    cleanup()
  })
})

describe('M15: Agent 超时错标修复 + 可配置', () => {
  it('waitForIdle 超时应落库 status=timeout 而非 error(DB 映射 aborted)', async () => {
    mocks.abortCallCount = 0
    // 注入小超时: 0.001 分钟 = 60ms
    mocks.agentTimeoutMins = 0.001
    agentMockState.promptImpl = () => Promise.resolve()
    // waitForIdle 永不 resolve → 触发 withTimeout 超时
    agentMockState.waitForIdleImpl = () => new Promise<void>(() => {})

    const cleanup = injectTestAgent('test-m15-timeout')
    const fakeWin = makeFakeWindow()

    // 引入被 mock 的 dbService 断言落库状态
    const { dbService } = await import('../../src/main/services/db-service')
    const updateExecutionMock = dbService.updateExecution as unknown as ReturnType<typeof vi.fn>
    updateExecutionMock.mockClear()

    const exec = await agentService.runAgent('test-m15-timeout', 'test', fakeWin as never)

    // 内存执行记录: timeout(此前被错标为 error)
    expect(exec?.status).toBe('timeout')
    expect(exec?.output).toMatch(/timed out/i)

    // DB 写入: CHECK 约束不含 'timeout',映射为 'aborted'
    expect(updateExecutionMock).toHaveBeenCalledTimes(1)
    const dbCall = updateExecutionMock.mock.calls[0]?.[1] as { status?: string }
    expect(dbCall?.status).toBe('aborted')

    // finally 块仍应 abort(超时后不再消耗 API token)
    expect(mocks.facadeAbortCount).toBeGreaterThanOrEqual(1)

    // 恢复
    mocks.agentTimeoutMins = 5
    agentMockState.waitForIdleImpl = () => Promise.resolve()
    cleanup()
  }, 15_000)

  it('非超时错误(LLM API error)仍落库 status=error/failure', async () => {
    mocks.abortCallCount = 0
    mocks.agentTimeoutMins = 5
    agentMockState.promptImpl = () => Promise.reject(new Error('LLM API error'))
    agentMockState.waitForIdleImpl = () => Promise.resolve()

    const cleanup = injectTestAgent('test-m15-error')
    const fakeWin = makeFakeWindow()

    const { dbService } = await import('../../src/main/services/db-service')
    const updateExecutionMock = dbService.updateExecution as unknown as ReturnType<typeof vi.fn>
    updateExecutionMock.mockClear()

    const exec = await agentService.runAgent('test-m15-error', 'test', fakeWin as never)

    expect(exec?.status).toBe('error')
    const dbCall = updateExecutionMock.mock.calls[0]?.[1] as { status?: string }
    expect(dbCall?.status).toBe('failure')

    agentMockState.promptImpl = () => Promise.resolve()
    cleanup()
  })

  it('显式 agentRuntime=pi 也会走 dsh 后端（Pi Agent 已移除）', async () => {
    mocks.agentRuntime = 'pi'
    agentMockState.promptImpl = () => Promise.resolve()
    agentMockState.waitForIdleImpl = () => Promise.resolve()
    const cleanup = injectTestAgent('test-backend-pi')
    const fakeWin = makeFakeWindow()
    const beforeMount = mocks.mountCount
    const beforeRuntime = mocks.dshRuntimeBuilt
    const beforeFacade = mocks.facadeCtorCount

    await agentService.runAgent('test-backend-pi', 'test', fakeWin as never)

    // DSH is always the backend now
    expect(mocks.facadeCtorCount).toBe(beforeFacade + 1)
    expect(mocks.dshRuntimeBuilt).toBe(beforeRuntime + 1)
    expect(mocks.mountCount).toBe(beforeMount + 1)
    cleanup()
  })

  it('agentRuntime=dsh 时按本次运行的工具集挂载，并在 finally 撤回', async () => {
    mocks.agentRuntime = 'dsh'
    agentMockState.promptImpl = () => Promise.resolve()
    agentMockState.waitForIdleImpl = () => Promise.resolve()
    const cleanup = injectTestAgent('test-backend-dsh')
    const fakeWin = makeFakeWindow()
    const beforePi = mocks.piAgentCtorCount
    const beforeMount = mocks.mountCount
    const beforeFacade = mocks.facadeCtorCount
    const beforeFacadeAbort = mocks.facadeAbortCount

    await agentService.runAgent('test-backend-dsh', 'test', fakeWin as never)

    // 没有偷偷回落到 pi
    expect(mocks.piAgentCtorCount).toBe(beforePi)
    expect(mocks.facadeCtorCount).toBe(beforeFacade + 1)
    expect(mocks.mountCount).toBe(beforeMount + 1)
    expect(mocks.releaseCount).toBe(mocks.mountCount)
    expect(mocks.facadeAbortCount).toBe(beforeFacadeAbort + 1)
    // 工具走插件环境变量。这次带上的 patch 是技能目录，不是带令牌的 mcp 文件。
    expect((mocks.lastMount as { label: string }).label).toBe('test-backend-dsh')
    expect(mocks.dshRuntimeOpts).toMatchObject({
      patches: [expect.stringContaining('eaa-skills.cordis.patch.yml')],
      // 界面选的推理档位必须随 initialize 定死进子进程；凭据/端点指纹带着，
      // 改了 key 或 Base URL 的下一轮才会换新进程
      reasoningEffort: 'medium',
      configFingerprint: '',
    })
    // 提示词改写用的映射与端点同名，否则模型会按裸名调用不存在的工具
    const init = mocks.facadeInit as { toolNameMap: Record<string, string> }
    expect(Object.keys(init.toolNameMap)).toEqual(
      (mocks.lastMount as { tools: unknown[] }).tools.map((t) => (t as { name: string }).name),
    )
    mocks.agentRuntime = 'dsh'
    cleanup()
  })

  it("thinkingLevel='off' 时不给子进程传 reasoningEffort（dsh 会把 off 当成不支持的值）", async () => {
    mocks.agentRuntime = 'dsh'
    mocks.thinkingLevel = 'off'
    const cleanup = injectTestAgent('test-backend-dsh-off')
    await agentService.runAgent('test-backend-dsh-off', 'test', makeFakeWindow() as never)
    expect(
      (mocks.dshRuntimeOpts as { reasoningEffort?: string }).reasoningEffort,
    ).toBeUndefined()
    mocks.thinkingLevel = 'medium'
    mocks.agentRuntime = 'dsh'
    cleanup()
  })
})

