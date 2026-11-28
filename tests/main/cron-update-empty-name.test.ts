// batch 126 — cron:update 允许空 name,与 add 非对称
// add 侧明确拒空串;update 只查 typeof,空名经 Object.assign 落盘,
// 恢复侧也只查类型,空名永久存活 UI 空白。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((n: string) => (n === 'userData' ? path.join(fileTmpDir(), 'eaa-cron-empty') : '')),
  updateTask: vi.fn(() => ({ success: true })),
  handlers: new Map<string, (e: unknown, ...args: unknown[]) => Promise<{ success: boolean; error?: string }>>(),
}))

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))
vi.mock('../../src/main/services/cron-service', () => ({
  cronService: {
    updateTask: mocks.updateTask,
    toggleTask: vi.fn(),
    addTask: vi.fn(),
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

describe('cron:update — 空名拒绝', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    registerCronHandlers(null as never)
    mocks.updateTask.mockReturnValue({ success: true })
  })

  it.each(['', '   '])('name=%j 拒绝(缺陷形态: 空名落盘)', async (bad) => {
    const h = mocks.handlers.get(IPC.IPC_CRON_UPDATE)!
    const r = await h(null, 'task-1', { name: bad })
    expect(r.success).toBe(false)
    expect(mocks.updateTask).not.toHaveBeenCalled()
  })

  it('合法名称照常(回归锚)', async () => {
    const h = mocks.handlers.get(IPC.IPC_CRON_UPDATE)!
    const r = await h(null, 'task-1', { name: '周报' })
    expect(r.success).toBe(true)
  })
})