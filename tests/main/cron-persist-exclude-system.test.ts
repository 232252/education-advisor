// =============================================================
// batch 87 — 自动备份系统任务不得持久化为用户任务
// 缺陷: isUserTask 未排除 'auto-backup'(注释明言不落盘 cron.user.json)。
// shutdown 落盘 → 重启 restore 经 addTask 生成 task-* 克隆
// (agentId __backup__) → 每日双备份、占用户配额。
// 契约: isUserTask('auto-backup')===false;恢复时跳过旧版误存条目。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  return {
    tmpDir: `${tmpBase}${sep}cron-persist-sys-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  }
})
const tmpDir = mocks.tmpDir

// logger 模块初始化即读 userData,须在导入被测模块前提供
vi.mock('electron', () => ({
  app: { getPath: () => mocks.tmpDir, isPackaged: false },
}))

import {
  isUserTask,
  restoreUserTasksFile,
} from '../../src/main/services/cron/task-persistence'

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
})

afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true })
})

describe('isUserTask — 系统任务排除', () => {
  it('auto-backup 不是用户任务', () => {
    expect(isUserTask('auto-backup')).toBe(false)
  })

  it('既有系统任务排除口径不变', () => {
    expect(isUserTask('agent-schedule-x')).toBe(false)
    expect(isUserTask('feishu-bitable-sync')).toBe(false)
    expect(isUserTask('task-123')).toBe(true)
  })
})

describe('restoreUserTasksFile — 旧版误存条目不克隆', () => {
  it('文件里的 auto-backup 条目恢复时被跳过', async () => {
    const file = path.join(tmpDir, 'cron.user.json')
    await fsp.writeFile(
      file,
      JSON.stringify({
        tasks: [
          {
            id: 'auto-backup',
            name: '定时自动备份',
            agentId: '__backup__',
            expression: '0 3 * * *',
            prompt: 'periodic auto backup',
            enabled: true,
          },
          {
            id: 'task-user-1',
            name: '用户任务',
            agentId: 'main',
            expression: '0 8 * * *',
            prompt: '早报',
            enabled: true,
          },
        ],
      }),
      'utf-8',
    )
    const added: Array<{ agentId?: string; name?: string }> = []
    const tasks = new Map<string, never>()
    await restoreUserTasksFile(file, {
      addTask: (t) => {
        added.push(t)
        return `task-new-${added.length}`
      },
      tasks: tasks as never,
    })
    expect(added).toHaveLength(1)
    expect(added[0].name).toBe('用户任务')
    expect(added.some((t) => t.agentId === '__backup__')).toBe(false)
  })
})
