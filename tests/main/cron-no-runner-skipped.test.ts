// batch 141 — executeCronTask 无 agentRunner 分支返回 'executed' 冒充旧结果
// 仅 console.warn 不 pushLog 不改 lastStatus 仍返回 'executed';handler 按旧
// lastStatus 映射 → 上次成功误报 completed/上次失败误报 failed/从未运行也报
// completed。batch129 已为撞锁路径确立 skipped 语义,此分支同型漏网。

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => 'C:/tmp', isPackaged: false },
}))

const { executeCronTask } = await import('../../src/main/services/cron/task-executor')

function makeCtx(agentRunner: unknown) {
  const task = {
    id: 'task-1',
    name: '无 runner',
    agentId: 'agent-1',
    expression: '0 9 * * *',
    prompt: 'do',
    enabled: true,
    lastStatus: 'success',
  }
  return {
    tasks: new Map([['task-1', task]]),
    mainWindow: {} as never,
    circuitBreaker: { recordFailure: vi.fn(), recordSuccess: vi.fn() },
    runningTasks: new Set<string>(),
    agentRunner,
    pushLog: vi.fn(),
    broadcastStatus: vi.fn(),
  }
}

describe('executeCronTask — 无 agentRunner', () => {
  it('无 runner 返回 skipped(缺陷形态: executed 冒充旧结果)', async () => {
    const ctx = makeCtx(null)
    const outcome = await executeCronTask(ctx as never, 'task-1', 'manual')
    expect(outcome).toBe('skipped')
    expect(ctx.pushLog).not.toHaveBeenCalled()
  })

  it('有 runner 照常 executed(回归锚)', async () => {
    const runner = vi.fn().mockResolvedValue({ status: 'success', output: 'ok' })
    const ctx = makeCtx(runner)
    const outcome = await executeCronTask(ctx as never, 'task-1', 'manual')
    expect(outcome).toBe('executed')
  })
})