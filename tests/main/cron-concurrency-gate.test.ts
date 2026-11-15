// =============================================================
// batch 39 — cron 并发闸门 release 须预留槽位
// release 先减计数再 resolve waiter,waiter 恢复前不预占;新任务
// 在此微任务间隙同步 acquire 即抢槽,waiter 醒来无条件 activeAgentRuns++
// → 并发数 > maxConcurrentCronTasks(配额保护失效)。
// 契约: 释放给 waiter 的槽位被预留,新任务不得抢占,在途并发不超 max。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  sendToRenderer: vi.fn(),
  log: vi.fn(),
  sendAgentAlert: vi.fn(),
}))

vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: mocks.getSettings },
}))
vi.mock('../../src/main/ipc/broadcast', () => ({ sendToRenderer: mocks.sendToRenderer }))
vi.mock('../../src/main/utils/logger', () => ({ log: mocks.log }))
vi.mock('../../src/main/services/feishu/alerts', () => ({
  FEISHU_PUSH_AGENT_IDS: [],
  sendAgentAlert: mocks.sendAgentAlert,
}))
vi.mock('../../src/main/services/cron/auto-backup-task', () => ({
  runAutoBackupExecution: vi.fn(),
}))
vi.mock('../../src/main/services/cron/bitable-sync', () => ({
  runBitableSyncExecution: vi.fn(),
}))

import { executeCronTask, type TaskExecutionCtx } from '../../src/main/services/cron/task-executor'

function deferred<T = void>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

function makeTask(id: string) {
  return {
    id,
    name: id,
    agentId: `agent-${id}`,
    prompt: 'p',
    expression: '0 8 * * *',
    enabled: true,
  } as never
}

function makeCtx(runner: TaskExecutionCtx['agentRunner']): TaskExecutionCtx {
  return {
    tasks: new Map([
      ['t1', makeTask('t1')],
      ['t2', makeTask('t2')],
      ['t3', makeTask('t3')],
    ]),
    mainWindow: {} as never,
    circuitBreaker: {
      isTripped: () => false,
      recordSuccess: vi.fn(),
      recordFailure: vi.fn(),
      reset: vi.fn(),
    } as never,
    runningTasks: new Set(),
    agentRunner: runner,
    pushLog: vi.fn(),
    broadcastStatus: vi.fn(),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.resetModules()
  mocks.getSettings.mockReturnValue({ general: { maxConcurrentCronTasks: 1, schedulerEnabled: true } })
})

describe('cron 并发闸门 — release 预留槽位', () => {
  it('waiter 恢复前新任务不得抢槽致并发超限', async () => {
    // 重新导入以隔离模块级 activeAgentRuns 计数
    const mod = await import('../../src/main/services/cron/task-executor')
    const d1 = deferred()
    const d2 = deferred()
    const d3 = deferred()
    let inFlight = 0
    let maxInFlight = 0
    const runner = vi.fn((agentId: string) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      const d = agentId === 'agent-t1' ? d1 : agentId === 'agent-t2' ? d2 : d3
      return d.promise.then(() => {
        inFlight--
        return { status: 'success', output: '' } as never
      })
    })
    const ctx = makeCtx(runner)

    // t1 占满唯一槽位
    const p1 = mod.executeCronTask(ctx, 't1', 'manual')
    await flush()
    expect(inFlight).toBe(1)

    // t2 排队等待槽位
    const p2 = mod.executeCronTask(ctx, 't2', 'manual')
    await flush()
    expect(inFlight).toBe(1) // t2 仍在排队

    // t1 完成 → release 减计数并 resolve t2 waiter(排入微任务),
    // 但 t2 的 acquire 续体尚未运行(槽位未预占)
    d1.resolve()
    // 两拍: 让 t1 的 finally release 执行完毕(计数已减、waiter 已 resolve),
    // 但 t2 waiter 续体(activeAgentRuns++)仍排在后面尚未跑
    await Promise.resolve()
    await Promise.resolve()

    // 此间隙 t3 同步进入 acquire — 计数已减为 0,无预占则 t3 抢槽成功
    const p3 = mod.executeCronTask(ctx, 't3', 'manual')
    await flush()

    // t2 恢复后无条件 ++,与 t3 同时在途 → 并发 2 > max=1(缺陷)
    // 契约: 释放给 waiter 的槽位被预留,t3 不得抢占,在途并发不超 max=1
    expect(maxInFlight).toBe(1)

    d2.resolve()
    await flush()
    d3.resolve()
    await flush()
    await Promise.all([p1, p2, p3])
  })
})