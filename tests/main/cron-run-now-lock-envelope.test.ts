// batch 129 — runNow 撞 per-task 锁被静默跳过,信封按上一次 lastStatus 误报
// 锁命中直接 return 不改 lastStatus;handler await 后读 after.lastStatus
// 映射信封 — 上次失败则本次跳过误报 failed,上次成功误报 completed。
// 契约: 撞锁返回 skipped 语义,不冒充执行结果。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((n: string) => (n === 'userData' ? path.join(fileTmpDir(), 'eaa-cron-lock') : '')),
  runNow: vi.fn(),
  listTasks: vi.fn(),
  handlers: new Map<string, (e: unknown, ...args: unknown[]) => Promise<{ success: boolean; message?: string }>>(),
}))

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))
vi.mock('../../src/main/services/cron-service', () => ({
  cronService: {
    runNow: mocks.runNow,
    listTasks: mocks.listTasks,
    addTask: vi.fn(),
    toggleTask: vi.fn(),
    updateTask: vi.fn(),
    removeTask: vi.fn(),
    setMainWindow: vi.fn(),
    loadPersistedLogs: vi.fn(async () => {}),
    loadUserTasks: vi.fn(async () => {}),
    getLogs: vi.fn(() => []),
  },
}))
vi.mock('../../src/main/services/agent-service', () => ({
  agentService: { hasAgent: vi.fn(() => true) },
}))
vi.mock('../../src/main/ipc/handle', () => ({
  handleIpc: (channel: string, fn: (e: unknown, ...args: unknown[]) => Promise<{ success: boolean; message?: string }>) => {
    mocks.handlers.set(channel, fn)
  },
}))

import { registerCronHandlers } from '../../src/main/ipc/cron-handlers'
import * as IPC from '../../src/shared/ipc-channels'

describe('cron:run-now — 撞锁信封', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    registerCronHandlers(null as never)
    mocks.listTasks.mockReturnValue([
      { id: 't1', name: '周报', lastStatus: 'success' },
    ])
  })

  it('撞锁跳过不得报 completed(缺陷形态: 按上次 success 误报)', async () => {
    mocks.runNow.mockResolvedValue('skipped')
    const h = mocks.handlers.get(IPC.IPC_CRON_RUN_NOW)!
    const r = await h(null, 't1')
    expect(r.message).not.toBe('Task execution completed')
    expect(r.message?.toLowerCase()).toContain('skip')
  })

  it('撞锁跳过也不得按上次 error 误报 failed', async () => {
    mocks.listTasks.mockReturnValue([{ id: 't1', name: '周报', lastStatus: 'error' }])
    mocks.runNow.mockResolvedValue('skipped')
    const h = mocks.handlers.get(IPC.IPC_CRON_RUN_NOW)!
    const r = await h(null, 't1')
    expect(r.message).not.toBe('Task execution failed')
  })

  it('正常执行成功照常 completed(回归锚)', async () => {
    mocks.runNow.mockResolvedValue('executed')
    const h = mocks.handlers.get(IPC.IPC_CRON_RUN_NOW)!
    const r = await h(null, 't1')
    expect(r.success).toBe(true)
    expect(r.message).toBe('Task execution completed')
  })

  it('执行失败照常 failed(回归锚)', async () => {
    mocks.runNow.mockResolvedValue('executed')
    mocks.listTasks.mockReturnValue([{ id: 't1', name: '周报', lastStatus: 'error' }])
    const h = mocks.handlers.get(IPC.IPC_CRON_RUN_NOW)!
    const r = await h(null, 't1')
    expect(r.success).toBe(false)
  })
})