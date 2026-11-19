// batch 136 — cron 恢复不校验 lastRunAt/lastStatus → 错误重复补跑
// batch123 守卫了 name/agentId/prompt/enabled 独漏这两项;
// lastRunAt 字符串/NaN 时 compensateMissedExecution 的 >= 恒 false
// → 已覆盖槽位仍补跑,重复消耗 agent 额度。契约: 非有限值丢弃不回填。

import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmp = vi.hoisted(() => {
  const os = require('node:os') as typeof import('node:os')
  const path = require('node:path') as typeof import('node:path')
  return {
    dir: path.join(os.tmpdir(), `cron-restore-lr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => tmp.dir, isPackaged: false },
}))

import { restoreUserTasksFile } from '../../src/main/services/cron/task-persistence'
import type { CronTask } from '../../src/shared/types'

const FILE = path.join(tmp.dir, 'cron.user.json')

function userTask(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-lr-1',
    name: '时间戳守卫',
    agentId: 'weekly-reporter',
    expression: '0 8 * * 1',
    prompt: '生成周报',
    enabled: true,
    ...overrides,
  }
}

function makeCtx() {
  const tasks = new Map<string, CronTask>()
  return {
    tasks,
    addTask: (t: Omit<CronTask, 'id'>) => {
      const id = `task-${tasks.size + 1}`
      tasks.set(id, { ...t, id } as CronTask)
      return id
    },
  }
}

describe('restoreUserTasksFile — lastRunAt/lastStatus 守卫', () => {
  beforeAll(async () => {
    await fsp.mkdir(tmp.dir, { recursive: true })
  })
  afterAll(async () => {
    await fsp.rm(tmp.dir, { recursive: true, force: true }).catch(() => {})
    vi.restoreAllMocks()
  })

  it('lastRunAt 字符串不回填(缺陷形态: >= 恒 false 重复补跑)', async () => {
    await fsp.writeFile(
      FILE,
      JSON.stringify({ tasks: [userTask({ lastRunAt: String(Date.now()) })] }),
    )
    const ctx = makeCtx()
    await restoreUserTasksFile(FILE, ctx)
    const restored = [...ctx.tasks.values()][0]
    expect(restored).toBeDefined()
    expect(restored?.lastRunAt).toBeUndefined()
  })

  it('lastRunAt NaN 不回填', async () => {
    await fsp.writeFile(FILE, JSON.stringify({ tasks: [userTask({ lastRunAt: Number.NaN })] }))
    const ctx = makeCtx()
    await restoreUserTasksFile(FILE, ctx)
    expect([...ctx.tasks.values()][0]?.lastRunAt).toBeUndefined()
  })

  it('lastStatus 非法值不回填', async () => {
    await fsp.writeFile(FILE, JSON.stringify({ tasks: [userTask({ lastStatus: 'bogus' })] }))
    const ctx = makeCtx()
    await restoreUserTasksFile(FILE, ctx)
    expect([...ctx.tasks.values()][0]?.lastStatus).toBeUndefined()
  })

  it('合法 lastRunAt/lastStatus 照常回填(回归锚)', async () => {
    const ts = Date.now() - 3600_000
    await fsp.writeFile(
      FILE,
      JSON.stringify({ tasks: [userTask({ lastRunAt: ts, lastStatus: 'success' })] }),
    )
    const ctx = makeCtx()
    await restoreUserTasksFile(FILE, ctx)
    const restored = [...ctx.tasks.values()][0]
    expect(restored?.lastRunAt).toBe(ts)
    expect(restored?.lastStatus).toBe('success')
  })
})