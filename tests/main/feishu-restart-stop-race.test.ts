// =============================================================
// batch 72 — restartClient 在途 stop 不得复活僵尸连接
// 缺陷: restartClient await start 期间用户 stop() → stop 关闭旧 WS
// 并置 null,但在途 start resolve 后无 userStopped/归属复检:
//   - SDK autoReconnect 可复活该实例,onReady 仍把状态置 connected(僵尸)
//   - startStatusPolling 重新武装 stop 已清掉的定时器(泄漏)
// 修法参照 wecom ws-client connGeneration: stop/start 递增代数,
// await 后失配即关闭本次实例静默返回。
// 时序构造(真实定时器,不用 fake — 本环境该客户端 promise 续体在
// fake timers 下调度异常): 第二次 start 挂起 → stop → release → 复查。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  wsInstances: [] as Array<{
    start: ReturnType<typeof vi.fn>
    close: ReturnType<typeof vi.fn>
    getConnectionStatus: ReturnType<typeof vi.fn>
    opts: { onReady?: () => void; onReconnected?: () => void }
  }>,
  wsState: 'connected',
  registeredHandles: null as Record<string, (data: unknown) => unknown> | null,
  replyMock: vi.fn(),
  resumeHandlers: [] as Array<() => void>,
  dispatchMock: vi.fn(),
  /** 第二次 start(守护重启)的释放器;null=立即 resolve */
  releaseRestart: null as (() => void) | null,
  restartEntered: false,
}))

vi.mock('@larksuiteoapi/node-sdk', () => ({
  WSClient: class {
    start = vi.fn(() => {
      if (this.start.mock.calls.length >= 2 && mocks.releaseRestart) {
        mocks.restartEntered = true
        return new Promise<void>((r) => {
          const prev = mocks.releaseRestart
          mocks.releaseRestart = () => {
            prev?.()
            r()
          }
        })
      }
      return Promise.resolve()
    })
    close = vi.fn()
    getConnectionStatus = vi.fn(() => ({ state: mocks.wsState, reconnectAttempts: 0 }))
    opts: Record<string, unknown>
    constructor(opts: { onReady?: () => void; onReconnected?: () => void }) {
      this.opts = opts
      mocks.wsInstances.push(this as never)
    }
  },
  Client: class {
    im = { message: { reply: mocks.replyMock } }
  },
  EventDispatcher: class {
    register(handles: Record<string, (data: unknown) => unknown>) {
      mocks.registeredHandles = handles
      return this
    }
  },
  AppType: { SelfBuild: 1 },
  Domain: { Feishu: 'https://open.feishu.cn' },
  LoggerLevel: { warn: 2, debug: 0, info: 1, error: 3 },
}))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp'), isPackaged: false },
  powerMonitor: {
    on: vi.fn((_event: string, cb: () => void) => mocks.resumeHandlers.push(cb)),
    removeListener: vi.fn(),
  },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
vi.mock('../../src/main/services/agent-service', () => ({
  agentService: { listAgents: () => [], runAgent: vi.fn(), getHistory: () => [] },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: vi.fn() },
  getErrorMessage: vi.fn((r: { stderr?: string }) => r?.stderr ?? 'error'),
}))
vi.mock('../../src/main/services/channels/runtime/command/router', () => ({
  createDefaultRouter: () => ({ dispatch: mocks.dispatchMock }),
  CommandContext: {},
}))

import { feishuBotService } from '../../src/main/services/channels/adapters/feishu/connection'

const VALID_APP_ID = `cli_${'a'.repeat(16)}`

beforeEach(() => {
  mocks.wsInstances = []
  mocks.wsState = 'connected'
  mocks.registeredHandles = null
  mocks.resumeHandlers = []
  mocks.releaseRestart = null
  mocks.restartEntered = false
  mocks.replyMock.mockReset().mockResolvedValue({ code: 0, msg: 'ok' })
  mocks.dispatchMock.mockReset().mockResolvedValue('ok')
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve({ json: () => Promise.resolve({ code: 0, msg: 'ok' }) })),
  )
})

afterEach(async () => {
  // 先释放挂起的重启,避免 stop 后残留悬挂 promise
  mocks.releaseRestart?.()
  mocks.releaseRestart = null
  await feishuBotService.stop()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 触发守护重启并等到第二次 start 真正挂起 */
async function enterInflightRestart() {
  await feishuBotService.start(VALID_APP_ID, 'secret', null)
  const inst = mocks.wsInstances[0]
  expect(inst.start).toHaveBeenCalledTimes(1)
  // 挂起第二次 start
  mocks.releaseRestart = () => {}
  // 用系统唤醒触发 restartClient(与守护同一入口)
  mocks.wsState = 'connected'
  mocks.resumeHandlers[0]()
  await vi.waitFor(() => expect(mocks.restartEntered).toBe(true))
  expect(inst.start).toHaveBeenCalledTimes(2)
  return inst
}

describe('restartClient — 在途 stop 后旧协程不得复活连接', () => {
  it('重启在途时用户 stop → release 后不得置 connected/不得重臂轮询', async () => {
    const inst = await enterInflightRestart()
    // 重启在途(start 挂起)期间用户手动停止
    await feishuBotService.stop()
    expect(feishuBotService.getStatus().status).toBe('idle')
    const closeCallsAtStop = inst.close.mock.calls.length

    // 释放挂起的 start — 旧协程续体此刻执行
    mocks.releaseRestart?.()
    mocks.releaseRestart = null
    await new Promise((r) => setTimeout(r, 30))

    // 契约1: 状态不得被旧协程复活成 connected
    expect(feishuBotService.getStatus().status).not.toBe('connected')
    // 契约2: 旧实例须被再次强制关闭(stop 后 start 又建立了底层连接)
    expect(inst.close.mock.calls.length).toBeGreaterThan(closeCallsAtStop)
    // 契约3: 轮询定时器不得重新武装 — 推进 10s 不得再触发任何 start
    const startCalls = inst.start.mock.calls.length
    await new Promise((r) => setTimeout(r, 50))
    expect(inst.start.mock.calls.length).toBe(startCalls)
  })

  it('重启在途时 stop → 迟到的 onReady 回调不得置 connected', async () => {
    const inst = await enterInflightRestart()
    await feishuBotService.stop()
    mocks.releaseRestart?.()
    mocks.releaseRestart = null
    await new Promise((r) => setTimeout(r, 20))
    // SDK autoReconnect 复活实例后回调 onReady — 服务已停,必须忽略
    inst.opts.onReady?.()
    expect(feishuBotService.getStatus().status).not.toBe('connected')
  })

  it('正常重启(无 stop)不受影响: release 后守护继续工作(回归锚)', async () => {
    const inst = await enterInflightRestart()
    mocks.releaseRestart?.()
    mocks.releaseRestart = null
    await new Promise((r) => setTimeout(r, 20))
    // 未 stop: 服务仍活跃,状态轮询可用(failed 时还能再次守护重启)
    expect(feishuBotService.isUserStopped()).toBe(false)
    mocks.wsState = 'failed'
    await vi.waitFor(() => expect(inst.start.mock.calls.length).toBeGreaterThanOrEqual(3), {
      timeout: 8000,
    })
  })
})