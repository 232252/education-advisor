// =============================================================
// batch 165 — cronService.resetScheduleStateForFactoryReset(内存侧清理)
//
// factoryResetAll 只删文件是不够的:内存任务/覆盖还在,任何 toggle 或退出 flush
// 都会把旧任务写回(教师看到"重置成功",重启后任务复活)。这里锁内存侧契约:
//   1. 清掉全部用户任务(系统任务保留给 register/sync 重建);
//   2. 清掉 agent-schedule 覆盖与 deleted 墓碑;
//   3. 取消挂起的节流写盘,且之后的 flush 只落空表(不会复活旧任务)。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const root = `${tmpBase}${sep}cron-reset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    root,
    userDataDir: `${root}${sep}userData`,
    eaaDataDir: `${root}${sep}eaa-data`,
    dbPath: `${root}${sep}workstation.db`,
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return mocks.userDataDir
      throw new Error(`Unexpected path: ${name}`)
    },
    getVersion: () => '0.1.0-test',
    isPackaged: false,
  },
  BrowserWindow: class {},
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  setLogLevel: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: () => ({ general: { schedulerEnabled: true }, backup: { keep: 7 } }),
    update: vi.fn(),
    flush: vi.fn(async () => {}),
    reloadFromDisk: vi.fn(),
  },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getSecret: vi.fn(() => '') },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { getDataDir: () => mocks.eaaDataDir, shutdown: vi.fn() },
}))
vi.mock('../../src/main/services/db-service', () => ({
  dbService: { getDbPath: () => mocks.dbPath, close: vi.fn(async () => {}), checkpointWal: vi.fn(() => true) },
}))
vi.mock('../../src/main/services/paths', () => ({
  getAppPaths: () => ({
    academicsDir: `${mocks.root}\\academics`,
    profilesDir: `${mocks.root}\\profiles`,
    gradingDir: `${mocks.root}\\grading`,
  }),
}))

import { cronService } from '../../src/main/services/cron-service'

const userTasksFile = () => path.join(mocks.userDataDir, 'cron.user.json')
const overridesFile = () => path.join(mocks.userDataDir, 'cron.schedule-overrides.json')
const sep = process.platform === 'win32' ? '\\' : '/'

async function readJson(file: string): Promise<{ tasks?: Array<{ name: string }>; enabled?: Record<string, boolean>; deleted?: string[] }> {
  return JSON.parse(await fsp.readFile(file, 'utf-8')) as never
}

/** 直接访问私有状态(仓库既有测试同口径:测试可直接戳实例字段) */
function priv() {
  return cronService as unknown as {
    scheduleOverrides: Map<string, boolean>
    scheduleDeleted: Set<string>
    userTasksWriteTimer: unknown
    scheduleOverridesWriteTimer: unknown
  }
}

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
  await fsp.mkdir(`${mocks.eaaDataDir}${sep}entities`, { recursive: true })
  await fsp.writeFile(
    path.join(mocks.userDataDir, 'settings.json'),
    JSON.stringify({ general: { theme: 'light' } }),
    'utf-8',
  )
})
afterAll(async () => {
  await cronService.shutdown().catch(() => {})
  await fsp.rm(mocks.root, { recursive: true, force: true }).catch(() => {})
})
beforeEach(async () => {
  for (const t of cronService.listTasks()) cronService.removeTask(t.id)
  await cronService.persistUserTasksNow()
})

describe('resetScheduleStateForFactoryReset', () => {
  it('清空用户任务 + agent-schedule 覆盖 + 取消挂起写盘,返回清理数量', async () => {
    cronService.addTask({
      name: '重置前的任务',
      agentId: 'main',
      expression: '0 9 * * *',
      prompt: 'p',
      enabled: true,
      modelTier: 'low_cost',
    })
    // 模拟既有 agent-schedule 覆盖/墓碑(自动任务启用状态属于用户数据)
    priv().scheduleOverrides.set('agent-schedule-x', false)
    priv().scheduleDeleted.add('agent-schedule-y')
    // 制造一个挂起的节流写盘
    const tasks = cronService.listTasks()
    const first = tasks[0]
    if (first) cronService.toggleTask(first.id, false)
    expect(priv().userTasksWriteTimer).not.toBeNull()

    const removed = cronService.resetScheduleStateForFactoryReset()

    expect(removed).toBe(1)
    expect(cronService.listTasks().filter((t) => t.name === '重置前的任务')).toEqual([])
    expect(priv().scheduleOverrides.size).toBe(0)
    expect(priv().scheduleDeleted.size).toBe(0)
    expect(priv().userTasksWriteTimer).toBeNull()
    expect(priv().scheduleOverridesWriteTimer).toBeNull()
  })

  it('重置后的 flush 只落空表,不复活旧任务(重启不反弹)', async () => {
    cronService.addTask({
      name: '会反弹的任务',
      agentId: 'main',
      expression: '0 9 * * *',
      prompt: 'p',
      enabled: true,
      modelTier: 'low_cost',
    })
    await cronService.persistUserTasksNow()
    cronService.resetScheduleStateForFactoryReset()
    // 模拟退出时 graceful shutdown 的 flush
    await cronService.persistUserTasksNow()

    const userFile = await readJson(userTasksFile())
    expect(userFile.tasks ?? []).toEqual([])
    const overrides = await readJson(overridesFile())
    expect(overrides.enabled ?? {}).toEqual({})
    expect(overrides.deleted ?? []).toEqual([])
  })
})
