// batch 123 — cron 恢复侧缺字段类型校验(add 侧 batch121 刚修,restore 漏网)
// 损坏/手改 cron.user.json 中 agentId:123、enabled:'false'(truthy)、
// name 非字符串的任务照常恢复调度,每次触发报错或 UI 渲染 undefined。

import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const { tmpDir } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path')
  return {
    tmpDir: path.join(os.tmpdir(), `cron-restore-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false },
}))

import { restoreUserTasksFile } from '../../src/main/services/cron/task-persistence'
import type { CronTask } from '../../src/shared/types'

const FILE = path.join(tmpDir, 'cron.user.json')

function userTask(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    name: '周报',
    agentId: 'weekly-reporter',
    expression: '0 8 * * 1',
    prompt: '生成周报',
    enabled: true,
    ...overrides,
  }
}

describe('restoreUserTasksFile — 字段类型守卫', () => {
  beforeAll(async () => {
    await fsp.mkdir(tmpDir, { recursive: true })
  })
  afterAll(async () => {
    try {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    vi.restoreAllMocks()
  })

  it('agentId 非字符串跳过(缺陷形态: 照常恢复)', async () => {
    await fsp.writeFile(FILE, JSON.stringify({ tasks: [userTask({ agentId: 123 })] }))
    const added: unknown[] = []
    await restoreUserTasksFile(FILE, {
      addTask: (t) => {
        added.push(t)
        return 'new-1'
      },
      tasks: new Map<string, CronTask>(),
    })
    expect(added).toHaveLength(0)
  })

  it("enabled:'false' 字符串跳过(缺陷形态: truthy 持续调度)", async () => {
    await fsp.writeFile(FILE, JSON.stringify({ tasks: [userTask({ enabled: 'false' })] }))
    const added: unknown[] = []
    await restoreUserTasksFile(FILE, {
      addTask: (t) => {
        added.push(t)
        return 'new-1'
      },
      tasks: new Map<string, CronTask>(),
    })
    expect(added).toHaveLength(0)
  })

  it('name/prompt 非字符串跳过', async () => {
    await fsp.writeFile(
      FILE,
      JSON.stringify({ tasks: [userTask({ name: 42 }), userTask({ id: 'user-2', prompt: {} })] }),
    )
    const added: unknown[] = []
    await restoreUserTasksFile(FILE, {
      addTask: (t) => {
        added.push(t)
        return 'new-1'
      },
      tasks: new Map<string, CronTask>(),
    })
    expect(added).toHaveLength(0)
  })

  it('合法任务照常恢复(回归锚)', async () => {
    await fsp.writeFile(FILE, JSON.stringify({ tasks: [userTask()] }))
    const added: unknown[] = []
    await restoreUserTasksFile(FILE, {
      addTask: (t) => {
        added.push(t)
        return 'new-1'
      },
      tasks: new Map<string, CronTask>(),
    })
    expect(added).toHaveLength(1)
  })
})