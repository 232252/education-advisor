// batch 116 — cron IPC toggle/update 对 enabled 及 patch 字段零类型校验
// toggle 传字符串 'false'(truthy)→ 任务被启用并落盘脏值持续调度;
// update 的 enabled/name/prompt 任意类型经 Object.assign 入库。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((n: string) => (n === 'userData' ? path.join(fileTmpDir(), 'eaa-cron-type') : '')),
  toggleTask: vi.fn(),
  updateTask: vi.fn(),
  hasAgent: vi.fn(() => true),
  handlers: new Map<string, (e: unknown, ...args: unknown[]) => Promise<{ success: boolean; error?: string }>>(),
}))

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))
vi.mock('../../src/main/services/cron-service', () => ({
  cronService: {
    toggleTask: mocks.toggleTask,
    updateTask: mocks.updateTask,
    listTasks: vi.fn(() => []),
    addTask: vi.fn(),
    removeTask: vi.fn(),
    runNow: vi.fn(),
    setMainWindow: vi.fn(),
    loadPersistedLogs: vi.fn(async () => {}),
    loadUserTasks: vi.fn(async () => {}),
  },
}))
vi.mock('../../src/main/services/agent-service', () => ({
  agentService: { hasAgent: mocks.hasAgent },
}))

vi.mock('../../src/main/ipc/handle', () => ({
  handleIpc: (channel: string, fn: (e: unknown, ...args: unknown[]) => Promise<{ success: boolean; error?: string }>) => {
    mocks.handlers.set(channel, fn)
  },
}))

import { registerCronHandlers } from '../../src/main/ipc/cron-handlers'
import * as IPC from '../../src/shared/ipc-channels'

const handlers = mocks.handlers

describe('cron toggle/update — 类型守卫', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
    registerCronHandlers(null as never)
    mocks.toggleTask.mockReturnValue({ success: true })
    mocks.updateTask.mockReturnValue({ success: true })
  })

  it.each(['false', 'true', 0, 1, null, undefined])(
    'toggle enabled=%s 非布尔拒绝(缺陷形态: truthy 脏值启用)',
    async (bad) => {
      const h = handlers.get(IPC.IPC_CRON_TOGGLE)!
      const r = await h(null, 'task-1', bad)
      expect(r.success).toBe(false)
      expect(mocks.toggleTask).not.toHaveBeenCalled()
    },
  )

  it('toggle 布尔照常(回归锚)', async () => {
    const h = handlers.get(IPC.IPC_CRON_TOGGLE)!
    const r = await h(null, 'task-1', false)
    expect(r.success).toBe(true)
    expect(mocks.toggleTask).toHaveBeenCalledWith('task-1', false)
  })

  it('update enabled 非布尔拒绝', async () => {
    const h = handlers.get(IPC.IPC_CRON_UPDATE)!
    const r = await h(null, 'task-1', { enabled: 'false' })
    expect(r.success).toBe(false)
    expect(mocks.updateTask).not.toHaveBeenCalled()
  })

  it('update name/prompt 非字符串拒绝', async () => {
    const h = handlers.get(IPC.IPC_CRON_UPDATE)!
    expect((await h(null, 'task-1', { name: 123 })).success).toBe(false)
    expect((await h(null, 'task-1', { prompt: {} })).success).toBe(false)
    expect(mocks.updateTask).not.toHaveBeenCalled()
  })

  it('update 合法 patch 照常(回归锚)', async () => {
    const h = handlers.get(IPC.IPC_CRON_UPDATE)!
    const r = await h(null, 'task-1', { enabled: true, name: '周报' })
    expect(r.success).toBe(true)
    expect(mocks.updateTask).toHaveBeenCalled()
  })
})