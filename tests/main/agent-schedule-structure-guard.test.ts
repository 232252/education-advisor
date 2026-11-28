// batch 114 — agent 自动任务重建绕过 shared 结构校验
// task-persistence syncAgentScheduleTasks 与 scheduler-binding scheduleCronJob
// 只用裸 cron.validate(R151 已证其对 7+ 字段误返回 true);用户 IPC 走
// shared 5/6 字段闸,agent YAML 同表达式却建任务并注册 — 双端契约漂移。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((n: string) => (n === 'userData' ? path.join(fileTmpDir(), 'eaa-agent-sched-guard') : '')),
}))

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))

import { syncAgentScheduleTasks } from '../../src/main/services/cron/task-persistence'
import type { CronTask } from '../../src/shared/types'

function makeAgent(schedule: string[]) {
  return {
    id: 'governor',
    name: '督导',
    schedule,
    schedulePrompts: schedule.map(() => '检查'),
    modelTier: 'low_cost' as const,
  }
}

describe('syncAgentScheduleTasks — 结构校验与 IPC 同口径', () => {
  it('7 字段表达式不建任务(缺陷形态: node-cron 误判合法照常建)', () => {
    const tasks = new Map<string, CronTask>()
    const scheduled: string[] = []
    syncAgentScheduleTasks([makeAgent(['0 0 8 * * * *'])], {
      tasks,
      schedule: (id) => scheduled.push(id),
      unschedule: () => {},
    })
    expect(tasks.size).toBe(0)
    expect(scheduled).toHaveLength(0)
  })

  it('倒序区间表达式不建任务(batch113 同口径)', () => {
    const tasks = new Map<string, CronTask>()
    syncAgentScheduleTasks([makeAgent(['50-10 * * * *'])], {
      tasks,
      schedule: () => {},
      unschedule: () => {},
    })
    expect(tasks.size).toBe(0)
  })

  it('合法 5 字段与宏照常建(回归锚)', () => {
    const tasks = new Map<string, CronTask>()
    syncAgentScheduleTasks([makeAgent(['0 6 * * *', '30 7 * * 1-5', '@daily'])], {
      tasks,
      schedule: () => {},
      unschedule: () => {},
    })
    expect(tasks.size).toBe(3)
  })

  it('6 字段结构合法但 node-cron 交叉闸拒绝时不建(双闸口径)', () => {
    // node-cron 实测对 '0 0 8 * * * *' 返回 false — shared 结构闸放行
    // 不等于可调度,交叉闸兜底防静默停摆。
    const tasks = new Map<string, CronTask>()
    syncAgentScheduleTasks([makeAgent(['0 0 8 * * * *'])], {
      tasks,
      schedule: () => {},
      unschedule: () => {},
    })
    expect(tasks.size).toBe(0)
  })
})