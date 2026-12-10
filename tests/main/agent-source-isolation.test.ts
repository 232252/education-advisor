// =============================================================
// M0: Agent 运行来源(source)隔离 — abort 误杀修复回归测试
// 场景(2026-09-12 装机实测 P0): 飞书 bot 与 UI 聊天共用 main agent,
// UI 切换会话时 switchSession 无差别 abort,把飞书触发的运行杀成半截话。
// 本文件锚定三件事:
//   1. source='channel' 的在途运行不受 UI abortAgent 影响
//   2. source='ui' 的运行 abort 后执行记录记 aborted(不再伪装 success)
//   3. 状态事件负载自动携带 source(status-tracking 登记表)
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
      `agent-source-isolation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      'userData',
    ),
    getPath: vi.fn((n: string) => (n === 'userData' ? mocks.userDataDir : '')),
    abortCallCount: 0,
    unsubscribeFn: vi.fn(),
    agentTimeoutMins: 5,
    /** 最近一次运行挂给 dsh 的工具(tool-bridge 替身记下来) */
    mountedTools: [] as { name?: string; execute?: (id: string, params: never, signal?: AbortSignal) => Promise<unknown> }[],
  }
})

// ipcMain.handle 给本文件里的 handleIpc 用(测试里借它造出「某条连接的宿主调用」这个上下文)
vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, isPackaged: false },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

// Agent mock: prompt 由测试外部控制 resolve 时机(模拟长任务中途被 abort)
const agentMockState = {
  waitForIdleImpl: (): Promise<void> => Promise.resolve(),
  promptImpl: (): Promise<void> => Promise.resolve(),
}

// DSH 替身 mock（替代已移除的 pi-agent-core）
vi.mock('../../src/main/services/dsh/agent-facade', () => ({
  createDshAgent: () => ({
    state: { tools: [], messages: [] },
    subscribe: () => mocks.unsubscribeFn,
    prompt: () => agentMockState.promptImpl(),
    waitForIdle: () => agentMockState.waitForIdleImpl(),
    abort: async () => { mocks.abortCallCount++ },
  }),
}))
vi.mock('../../src/main/services/dsh/tool-bridge', () => ({
  ensureActiveEaaToolBridge: async () => ({ port: 1, patchDir: '', close: async () => {} }),
  pluginProcessEnv: () => ({}),
  mountEaaAgentTools: async (opts: { tools?: typeof mocks.mountedTools }) => {
    mocks.mountedTools = opts.tools ?? []
    return {
      serverName: 'eaa-test',
      patchPath: '/tmp/test.patch.yml',
      toolNameMap: {},
      pluginEndpoints: [],
      endpoint: { url: 'http://127.0.0.1:1/mcp/x', token: 't', toolCount: 0 },
      release: async () => {},
    }
  },
}))
vi.mock('../../src/main/services/dsh/runtime', () => ({
  getDshRuntimeCwd: () => mocks.userDataDir,
  // 技能目录/角色说明挂载会读 sdk home；空串走兜底分支（与未配置真实环境一致）
  getDshSdkHome: () => '',
  getConfiguredDshBin: () => undefined,
  createDshRuntime: () => ({
    turnEvents: async function* () {
      yield { type: 'assistant/message', data: { turn: 1, step: 1, stream: [{ type: 'text-chunks', texts: ['ok'] }], usage: { inputTokens: 3, outputTokens: 1 } } }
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

vi.mock('./cron-service', () => ({
  cronService: {
    setAgentRunner: vi.fn(),
    syncAgentSchedules: vi.fn(() => new Map()),
    getNextRunAt: vi.fn(() => undefined),
  },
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
        // 本文件断言的是 pi 运行时的 Agent/abort 行为（agentRuntime 缺省现已是 dsh）；dsh 见 src/main/services/dsh/__tests__
        agentRuntime: 'dsh',
      },
      general: { agentTimeoutMins: mocks.agentTimeoutMins },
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

import { agentService } from '../../src/main/services/agent-service'
import { agentEvents } from '../../src/main/services/agent/agent-events'
import { handleIpc, invokeRegisteredHandler } from '../../src/main/ipc/handle'
import {
  resetTeacherConfirmForTests,
  resolveTeacherConfirm,
  setTeacherConfirmSender,
  type TeacherConfirmRequest,
} from '../../src/main/services/teacher-confirm'
import type { AgentStatusPayload } from '@shared/types'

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

/** 注入测试 agent 配置(复用 finally-abort 测试的注入方式); capabilities 缺省为空(不挂带确认的工具) */
function injectTestAgent(id: string, capabilities: string[] = []) {
  const agents = (agentService as unknown as { agents: Map<string, unknown> }).agents
  agents.set(id, {
    id,
    name: `Test ${id}`,
    role: 'test',
    description: 'test',
    enabled: true,
    modelTier: 'low_cost',
    schedule: [],
    capabilities,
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

/** 轮询等待某 agent 进入 runningAgents(执行真正开始) */
async function waitRunning(id: string, timeoutMs = 5000): Promise<void> {
  const map = (agentService as unknown as { runningAgents: Map<string, unknown> }).runningAgents
  const deadline = Date.now() + timeoutMs
  while (!map.has(id)) {
    if (Date.now() > deadline) throw new Error(`agent ${id} not running within ${timeoutMs}ms`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** 收集指定 agent 的进程内状态事件(返回 {payloads, stop}) */
function collectEvents(agentId: string): { payloads: AgentStatusPayload[]; stop: () => void } {
  const payloads: AgentStatusPayload[] = []
  const listener = (p: AgentStatusPayload) => {
    if (p.agentId === agentId) payloads.push(p)
  }
  agentEvents.on('status', listener)
  return { payloads, stop: () => agentEvents.off('status', listener) }
}

/** 可控 prompt:第一次调用挂起(测试中途 resolve 模拟长任务),续跑等后续调用立即 resolve */
function holdablePrompt(): { release: () => void } {
  let release!: () => void
  let firstServed = false
  agentMockState.promptImpl = () => {
    if (firstServed) return Promise.resolve()
    firstServed = true
    return new Promise<void>((res) => (release = res))
  }
  return { release: () => release() }
}

describe('M0: abort 来源隔离', () => {
  it("source='channel' 的在途运行不受 UI abortAgent 影响,照常跑完记 success", async () => {
    mocks.abortCallCount = 0
    const id = 'test-channel-guard'
    const cleanup = injectTestAgent(id)
    const fakeWin = makeFakeWindow()
    const events = collectEvents(id)

    const prompt = holdablePrompt()
    agentMockState.waitForIdleImpl = () => Promise.resolve()

    const runPromise = agentService.runAgent(id, '飞书指令', fakeWin as never, undefined, 'channel')
    await waitRunning(id)

    // UI 侧 abort(无 force):不得中止 channel 运行
    const aborted = await agentService.abortAgent(id)
    expect(aborted).toBe(false)
    expect(mocks.abortCallCount).toBe(0)

    // 运行照常完成
    prompt.release()
    const exec = await runPromise
    expect(exec?.status).toBe('success')

    // 状态事件负载带 source='channel'(渲染层据此过滤,不写入聊天会话)
    expect(events.payloads.filter((p) => p.source === 'channel').length).toBeGreaterThan(0)
    events.stop()
    cleanup()
  })

  it("source='ui' 的运行 abort 后执行记录记 aborted(不再伪装 success),DB 同步 aborted", async () => {
    mocks.abortCallCount = 0
    const id = 'test-ui-abort'
    const cleanup = injectTestAgent(id)
    const fakeWin = makeFakeWindow()

    const prompt = holdablePrompt()
    agentMockState.waitForIdleImpl = () => Promise.resolve()

    const runPromise = agentService.runAgent(id, '界面指令', fakeWin as never)
    await waitRunning(id)

    const aborted = await agentService.abortAgent(id)
    expect(aborted).toBe(true)
    expect(mocks.abortCallCount).toBeGreaterThanOrEqual(1)

    // pi-agent-core 语义: abort 后 prompt() 正常 resolve(走到成功路径)
    prompt.release()
    const exec = await runPromise
    expect(exec?.status).toBe('aborted')

    const { dbService } = await import('../../src/main/services/db-service')
    const updateExecutionMock = dbService.updateExecution as unknown as ReturnType<typeof vi.fn>
    const dbCall = updateExecutionMock.mock.calls.at(-1)?.[1] as { status?: string }
    expect(dbCall?.status).toBe('aborted')

    cleanup()
  })

  it("force=true 可中止 channel 运行(shutdown 场景)", async () => {
    mocks.abortCallCount = 0
    const id = 'test-force-abort'
    const cleanup = injectTestAgent(id)
    const fakeWin = makeFakeWindow()

    const prompt = holdablePrompt()
    agentMockState.waitForIdleImpl = () => Promise.resolve()

    const runPromise = agentService.runAgent(id, '飞书指令', fakeWin as never, undefined, 'channel')
    await waitRunning(id)

    const aborted = await agentService.abortAgent(id, undefined, { force: true })
    expect(aborted).toBe(true)
    expect(mocks.abortCallCount).toBeGreaterThanOrEqual(1)

    prompt.release()
    const exec = await runPromise
    expect(exec?.status).toBe('aborted')
    cleanup()
  })
})

// 网关按事件里的连接身份把状态事件定向发给发起这次运行的连接(#69 起 beta.24–29 的回归: 带 runId
// 的状态事件谁都收不到, 对话页停在「…」)。发起连接取自运行开始时宿主调用上下文里的 clientId。
describe('状态事件点名发起这次运行的连接', () => {
  const quickRun = () => {
    agentMockState.promptImpl = () => Promise.resolve()
    agentMockState.waitForIdleImpl = () => Promise.resolve()
  }

  it('在某条连接的调用里发起的运行: 这一次带 runId 的状态事件都带这条连接的 clientId', async () => {
    const id = 'test-run-owner'
    const cleanup = injectTestAgent(id)
    const events = collectEvents(id)
    quickRun()
    handleIpc('test:run-from-connection', async () =>
      agentService.runAgent(id, '你好', makeFakeWindow() as never, undefined, 'ui'),
    )
    try {
      await invokeRegisteredHandler(
        'test:run-from-connection',
        { webUi: true, principal: 'teacher', surface: 'internal-host', clientId: 'conn-owner' },
        [],
      )
      const scoped = events.payloads.filter((p) => p.runId !== undefined)
      expect(scoped.length).toBeGreaterThan(0)
      expect(scoped.every((p) => p.clientId === 'conn-owner')).toBe(true)
    } finally {
      events.stop()
      cleanup()
    }
  })

  it('不在任何连接的调用里发起的运行(定时任务 / 渠道触发): 状态事件不带 clientId', async () => {
    const id = 'test-run-no-owner'
    const cleanup = injectTestAgent(id)
    const events = collectEvents(id)
    quickRun()
    try {
      await agentService.runAgent(id, '定时指令', makeFakeWindow() as never, undefined, 'channel')
      const scoped = events.payloads.filter((p) => p.runId !== undefined)
      expect(scoped.length).toBeGreaterThan(0)
      expect(scoped.every((p) => p.clientId === undefined)).toBe(true)
    } finally {
      events.stop()
      cleanup()
    }
  })
})

// dsh 是独立子进程: 工具经 MCP(主进程里的 HTTP 服务)调回来执行, 不在发起这次运行的调用的上下文里。
// 挂工具时把这次运行的上下文绑给每个工具 —— 不然教师确认拿不到发起连接与会话号, 委托永远登记不上
// (第 4 批在真实窗口里走查时照出来: 确认请求只有 id / kind / detail)。
describe('挂给 dsh 的工具带着这次运行的调用上下文', () => {
  type MountedTool = {
    name?: string
    execute: (id: string, params: never, signal?: AbortSignal) => Promise<unknown>
  }
  const quickRun = () => {
    agentMockState.promptImpl = () => Promise.resolve()
    agentMockState.waitForIdleImpl = () => Promise.resolve()
  }
  /** 教师确认一弹出就取消, 记下请求 */
  function confirmSink(): TeacherConfirmRequest[] {
    const requests: TeacherConfirmRequest[] = []
    setTeacherConfirmSender((req) => {
      requests.push(req)
      void resolveTeacherConfirm(req.id, false)
    })
    return requests
  }
  const mounted = (name: string): MountedTool => {
    const tool = (mocks.mountedTools as MountedTool[]).find((t) => t.name === name)
    if (!tool) throw new Error(`挂给 dsh 的工具里没有 ${name}(共 ${mocks.mountedTools.length} 个)`)
    return tool
  }

  it('在某条连接的对话里发起的运行: 工具调回来时教师确认请求点名这条连接、带着会话号与运行号, 可以委托', async () => {
    const id = 'test-run-tools-bound'
    const cleanup = injectTestAgent(id, ['app_manage'])
    quickRun()
    mocks.mountedTools = []
    const requests = confirmSink()
    handleIpc('test:run-in-chat', async () =>
      agentService.runAgent(id, '把远程访问关掉', makeFakeWindow() as never, undefined, 'ui', {
        chatSessionId: 'sess-chat',
      }),
    )
    try {
      await invokeRegisteredHandler(
        'test:run-in-chat',
        { webUi: true, principal: 'teacher', surface: 'internal-host', clientId: 'conn-chat' },
        [],
      )
      // MCP 调回来时不在这条连接的调用里(测试自己就不在任何宿主调用里)
      await expect(mounted('remote_stop').execute('call-1', {} as never)).rejects.toThrow(
        '教师取消了远程访问操作',
      )
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        kind: 'remote-control',
        clientId: 'conn-chat',
        sessionId: 'sess-chat',
        runId: expect.stringMatching(/^run_/),
        canDelegate: true,
      })
    } finally {
      resetTeacherConfirmForTests()
      cleanup()
    }
  })

  it('不在任何连接的调用里发起的运行(定时任务 / 渠道触发): 工具照旧没有上下文, 确认请求点不了名、不能委托', async () => {
    const id = 'test-run-tools-unbound'
    const cleanup = injectTestAgent(id, ['app_manage'])
    quickRun()
    mocks.mountedTools = []
    const requests = confirmSink()
    try {
      await agentService.runAgent(
        id,
        '定时把远程访问关掉',
        makeFakeWindow() as never,
        undefined,
        'channel',
      )
      await expect(mounted('remote_stop').execute('call-1', {} as never)).rejects.toThrow(
        '教师取消了远程访问操作',
      )
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        kind: 'remote-control',
        clientId: undefined,
        sessionId: undefined,
        runId: undefined,
        canDelegate: false,
      })
    } finally {
      resetTeacherConfirmForTests()
      cleanup()
    }
  })
})
