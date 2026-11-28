// batch 121 — cron:add 漏校验 prompt/enabled(与 update 的 batch116 不对称)
// enabled:'false'(truthy 字符串)直落盘持续调度;prompt 缺失 undefined
// 喂给 agentRunner。update 侧已拒,add 入口漏网。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((n: string) => (n === 'userData' ? path.join(fileTmpDir(), 'eaa-cron-add') : '')),
  addTask: vi.fn(() => 'task-new'),
  hasAgent: vi.fn(() => true),
  handlers: new Map<string, (e: unknown, ...args: unknown[]) => Promise<{ success: boolean; error?: string }>>(),
}))

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))
vi.mock('../../src/main/services/cron-service', () => ({
  cronService: {
    addTask: mocks.addTask,
    toggleTask: vi.fn(),
    updateTask: vi.fn(),
    listTasks: vi.fn(() => []),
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

const validTask = {
  name: '周报',
  expression: '0 8 * * 1',
  agentId: 'weekly-reporter',
  prompt: '生成周报',
  enabled: true,
}

describe('cron:add — 类型守卫与 update 对称', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    registerCronHandlers(null as never)
    mocks.addTask.mockReturnValue('task-new')
  })

  it.each(['false', 'true', 0, 1, null])('enabled=%s 非布尔拒绝(缺陷形态: 脏值落盘)', async (bad) => {
    const h = mocks.handlers.get(IPC.IPC_CRON_ADD)!
    const r = await h(null, { ...validTask, enabled: bad })
    expect(r.success).toBe(false)
    expect(mocks.addTask).not.toHaveBeenCalled()
  })

  it('prompt 非字符串拒绝', async () => {
    const h = mocks.handlers.get(IPC.IPC_CRON_ADD)!
    const r = await h(null, { ...validTask, prompt: 123 })
    expect(r.success).toBe(false)
    expect(mocks.addTask).not.toHaveBeenCalled()
  })

  it('合法任务照常(回归锚)', async () => {
    const h = mocks.handlers.get(IPC.IPC_CRON_ADD)!
    const r = await h(null, validTask)
    expect(r.success).toBe(true)
    expect(mocks.addTask).toHaveBeenCalled()
  })

  it('enabled 缺省允许(服务层默认,回归锚)', async () => {
    const h = mocks.handlers.get(IPC.IPC_CRON_ADD)!
    const { enabled: _e, ...rest } = validTask
    const r = await h(null, rest)
    expect(r.success).toBe(true)
  })
})