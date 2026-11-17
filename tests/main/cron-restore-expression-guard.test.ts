// =============================================================
// batch 88 — 恢复用户任务必须校验 cron 表达式
// 缺陷: restoreUserTasksFile 不校验表达式(IPC add 有 H-3/R151 校验)。
// 手改/损坏的 cron.user.json 坏表达式任务 enabled=true 但
// scheduleCronJob validate 失败静默不注册 → 任务列表显示启用却永不触发。
// 契约: 非法表达式(空串/字段数 7+/语法错)恢复时跳过并记警告,
// 合法任务照常恢复。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  return {
    tmpDir: `${tmpBase}${sep}cron-restore-expr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => mocks.tmpDir, isPackaged: false },
}))

import { restoreUserTasksFile } from '../../src/main/services/cron/task-persistence'

const tmpDir = mocks.tmpDir

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
})

afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true })
})

async function writeTasks(tasks: unknown[]): Promise<string> {
  const file = path.join(tmpDir, `cron.user-${Math.random().toString(36).slice(2, 8)}.json`)
  await fsp.writeFile(file, JSON.stringify({ tasks }), 'utf-8')
  return file
}

function ctx() {
  const added: Array<{ name?: string; expression?: string }> = []
  return {
    added,
    ctx: {
      addTask: (t: { name?: string; expression?: string }) => {
        added.push(t)
        return `task-new-${added.length}`
      },
      tasks: new Map(),
    },
  }
}

describe('restoreUserTasksFile — 表达式校验', () => {
  it('空串表达式任务恢复时被跳过', async () => {
    const file = await writeTasks([
      { id: 'task-a', name: '空表达式', agentId: 'main', expression: '', enabled: true },
      { id: 'task-b', name: '正常', agentId: 'main', expression: '0 8 * * *', enabled: true },
    ])
    const { added, ctx: c } = ctx()
    await restoreUserTasksFile(file, c as never)
    expect(added).toHaveLength(1)
    expect(added[0].name).toBe('正常')
  })

  it('字段数 7 的表达式(node-cron 误接受)恢复时被跳过', async () => {
    const file = await writeTasks([
      {
        id: 'task-a',
        name: '七字段',
        agentId: 'main',
        expression: '0 0 8 * * * *',
        enabled: true,
      },
    ])
    const { added, ctx: c } = ctx()
    await restoreUserTasksFile(file, c as never)
    expect(added).toHaveLength(0)
  })

  it('语法错表达式恢复时被跳过', async () => {
    const file = await writeTasks([
      {
        id: 'task-a',
        name: '语法错',
        agentId: 'main',
        expression: '*/foo * * * *',
        enabled: true,
      },
    ])
    const { added, ctx: c } = ctx()
    await restoreUserTasksFile(file, c as never)
    expect(added).toHaveLength(0)
  })

  it('缺失/非字符串表达式恢复时被跳过', async () => {
    const file = await writeTasks([
      { id: 'task-a', name: '缺表达式', agentId: 'main', enabled: true },
      { id: 'task-b', name: '数字表达式', agentId: 'main', expression: 123, enabled: true },
    ])
    const { added, ctx: c } = ctx()
    await restoreUserTasksFile(file, c as never)
    expect(added).toHaveLength(0)
  })

  it('合法 5/6 字段表达式照常恢复(回归锚)', async () => {
    const file = await writeTasks([
      { id: 'task-a', name: '五字段', agentId: 'main', expression: '30 7 * * 1-5', enabled: true },
      { id: 'task-b', name: '六字段', agentId: 'main', expression: '0 30 7 * * *', enabled: true },
    ])
    const { added, ctx: c } = ctx()
    await restoreUserTasksFile(file, c as never)
    expect(added).toHaveLength(2)
  })
})
