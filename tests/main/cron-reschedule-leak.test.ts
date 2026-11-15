// =============================================================
// batch 37 — scheduleCronJob 重复注册须先销毁同 id 旧任务
// toggleTask(id,true) 对已启用任务直接 schedule(),scheduleCronJob
// 对同 id 旧 job 不 destroy 仅 Map 覆盖 → 旧 node-cron 任务永久存活、
// 重复触发(UI 重复点击启用即泄漏)。
// 契约: 注册同 id 新任务前,旧 job.destroy() 必须被调用,活跃 job 唯一。
// =============================================================

import { describe, expect, it, vi } from 'vitest'
import type { SchedulerBindingState } from '../../src/main/services/cron/scheduler-binding'

const mocks = vi.hoisted(() => ({
  log: vi.fn(),
  schedule: vi.fn(),
  validate: vi.fn(() => true),
}))

vi.mock('../../src/main/utils/logger', () => ({ log: mocks.log }))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: vi.fn(() => ({ general: { timezone: 'Asia/Shanghai' } })) },
}))
vi.mock('node-cron', () => ({
  default: { schedule: mocks.schedule, validate: mocks.validate },
  validate: mocks.validate,
}))

const { scheduleCronJob } = await import('../../src/main/services/cron/scheduler-binding')

function makeJob() {
  return {
    destroy: vi.fn(() => Promise.resolve()),
    getNextRun: vi.fn(() => new Date(Date.now() + 60_000)),
    on: vi.fn(),
  }
}

function makeState(): SchedulerBindingState {
  return {
    scheduledJobs: new Map(),
    nextRunAt: new Map(),
    runningTasks: new Set(),
    pushLog: vi.fn(),
  }
}

const task = { enabled: true, expression: '0 8 * * *' } as never

describe('scheduleCronJob — 重复注册销毁旧任务', () => {
  it('同 id 二次注册 → 旧 job.destroy 被调用,Map 仅留新 job', () => {
    mocks.schedule.mockReset()
    const oldJob = makeJob()
    const newJob = makeJob()
    mocks.schedule.mockReturnValueOnce(oldJob).mockReturnValueOnce(newJob)
    const state = makeState()

    scheduleCronJob(state, 't1', task, () => {})
    expect(state.scheduledJobs.get('t1')).toBe(oldJob)

    // 重复启用(未先 unschedule)
    scheduleCronJob(state, 't1', task, () => {})
    expect(oldJob.destroy).toHaveBeenCalledTimes(1)
    expect(state.scheduledJobs.get('t1')).toBe(newJob)
    expect(state.scheduledJobs.size).toBe(1)
  })

  it('首次注册不销毁任何任务(回归锚)', () => {
    mocks.schedule.mockReset()
    const job = makeJob()
    mocks.schedule.mockReturnValueOnce(job)
    const state = makeState()
    scheduleCronJob(state, 'fresh', task, () => {})
    expect(job.destroy).not.toHaveBeenCalled()
    expect(state.scheduledJobs.get('fresh')).toBe(job)
  })
})