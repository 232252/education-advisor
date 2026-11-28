// batch 129 — cron:add 纯空白 name 放行(与 update batch126 不对称)
// add 只查 length===0;update 已拒 trim().length===0。'   ' 经 addTask
// 落盘,恢复侧只查类型,任务列表永久空白名。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((n: string) => (n === 'userData' ? path.join(fileTmpDir(), 'eaa-cron-blank') : '')),
  addTask: vi.fn(() => 'task-new'),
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
  agentService: { hasAgent: vi.fn(() => true) },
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

describe('cron:add — 空白名拒绝', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    registerCronHandlers(null as never)
    mocks.addTask.mockReturnValue('task-new')
  })

  it.each(['   ', '\t\n'])('name=%j 拒绝(缺陷形态: 空白名落盘)', async (bad) => {
    const h = mocks.handlers.get(IPC.IPC_CRON_ADD)!
    const r = await h(null, { ...validTask, name: bad })
    expect(r.success).toBe(false)
    expect(mocks.addTask).not.toHaveBeenCalled()
  })

  it('合法名称照常(回归锚)', async () => {
    const h = mocks.handlers.get(IPC.IPC_CRON_ADD)!
    const r = await h(null, validTask)
    expect(r.success).toBe(true)
  })
})