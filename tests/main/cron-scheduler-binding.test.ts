// =============================================================
// scheduler-binding — unscheduleCronJob 注销防呆
// destroy() 抛错时不得静默吞掉(排障无从下手),且状态 Map 必须照常清理。
// =============================================================

import { describe, expect, it, vi } from 'vitest'
import type { SchedulerBindingState } from '../../src/main/services/cron/scheduler-binding'

const mocks = vi.hoisted(() => ({
  log: vi.fn(),
}))

vi.mock('../../src/main/utils/logger', () => ({
  log: mocks.log,
}))

vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: vi.fn(() => ({ general: { timezone: 'Asia/Shanghai' } })) },
}))

const { unscheduleCronJob } = await import('../../src/main/services/cron/scheduler-binding')

function makeState(job?: { destroy: () => unknown }): SchedulerBindingState {
  const scheduledJobs = new Map<string, never>()
  const nextRunAt = new Map<string, string>()
  if (job) {
    scheduledJobs.set('t1', job as never)
    nextRunAt.set('t1', new Date().toISOString())
  }
  return {
    scheduledJobs,
    nextRunAt,
    runningTasks: new Set<string>(),
    pushLog: vi.fn(),
  }
}

describe('unscheduleCronJob', () => {
  it('destroy 抛错 → 记录 warn 日志且状态照常清理(不得静默)', () => {
    mocks.log.mockClear()
    const state = makeState({
      destroy: () => {
        throw new Error('boom')
      },
    })
    unscheduleCronJob(state, 't1')
    expect(state.scheduledJobs.has('t1')).toBe(false)
    expect(state.nextRunAt.has('t1')).toBe(false)
    const warnCalls = mocks.log.mock.calls.filter((c) => c[0] === 'warn')
    expect(warnCalls.length).toBe(1)
    expect(String(warnCalls[0][2])).toContain('t1')
  })

  it('destroy 正常 → 无 warn,状态清理(回归锚)', () => {
    mocks.log.mockClear()
    const destroy = vi.fn(() => Promise.resolve())
    const state = makeState({ destroy })
    unscheduleCronJob(state, 't1')
    expect(destroy).toHaveBeenCalledTimes(1)
    expect(state.scheduledJobs.has('t1')).toBe(false)
    expect(mocks.log.mock.calls.filter((c) => c[0] === 'warn').length).toBe(0)
  })

  it('未知 id → 无操作不抛错(回归锚)', () => {
    const state = makeState()
    expect(() => unscheduleCronJob(state, 'ghost')).not.toThrow()
  })
})
