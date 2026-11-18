// =============================================================
// batch 98 — cron 调度时区无校验: settings.general.timezone 写入
// 'UTC+8'/'GMT+8'(模型/用户常见幻觉写法)后,node-cron LocalizedTime
// 构造 Intl.DateTimeFormat 抛 RangeError → scheduleCronJob 在
// tasks.set 之后抛错,任务残留 enabled=true 永不调度(静默停摆)。
// 契约: 非法 IANA 时区回退默认 Asia/Shanghai 正常注册;合法时区照常。
// 与 get_current_time(batch55)同口径: Intl 校验非法回退。
// =============================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SchedulerBindingState } from '../../src/main/services/cron/scheduler-binding'

const mocks = vi.hoisted(() => ({
  log: vi.fn(),
  getSettings: vi.fn(() => ({ general: { timezone: 'Asia/Shanghai' } })),
}))

vi.mock('../../src/main/utils/logger', () => ({
  log: mocks.log,
}))

vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: mocks.getSettings },
}))

const { scheduleCronJob, unscheduleCronJob } = await import(
  '../../src/main/services/cron/scheduler-binding'
)

function makeState(): SchedulerBindingState {
  return {
    scheduledJobs: new Map(),
    nextRunAt: new Map(),
    runningTasks: new Set<string>(),
    pushLog: vi.fn(),
  }
}

const task = {
  id: 't1',
  name: '时区任务',
  expression: '0 8 * * *',
  enabled: true,
} as never

afterEach(() => {
  mocks.getSettings.mockImplementation(() => ({ general: { timezone: 'Asia/Shanghai' } }))
})

describe('scheduleCronJob — 时区防呆', () => {
  it.each(['UTC+8', 'GMT+8', 'Beijing/Time', '亚洲/上海'])(
    '非法时区 %s 回退默认,任务正常注册不抛错',
    (tz) => {
      mocks.getSettings.mockImplementation(() => ({ general: { timezone: tz } }))
      const state = makeState()
      expect(() => scheduleCronJob(state, 't1', task, vi.fn())).not.toThrow()
      expect(state.scheduledJobs.has('t1')).toBe(true)
      expect(state.nextRunAt.has('t1')).toBe(true)
      unscheduleCronJob(state, 't1')
    },
  )

  it('合法 IANA 时区照常注册(回归锚)', () => {
    mocks.getSettings.mockImplementation(() => ({ general: { timezone: 'America/New_York' } }))
    const state = makeState()
    expect(() => scheduleCronJob(state, 't1', task, vi.fn())).not.toThrow()
    expect(state.scheduledJobs.has('t1')).toBe(true)
    unscheduleCronJob(state, 't1')
  })

  it('时区缺失/空串回退默认(回归锚)', () => {
    mocks.getSettings.mockImplementation(() => ({ general: { timezone: '' } }))
    const state = makeState()
    expect(() => scheduleCronJob(state, 't1', task, vi.fn())).not.toThrow()
    expect(state.scheduledJobs.has('t1')).toBe(true)
    unscheduleCronJob(state, 't1')
  })
})
