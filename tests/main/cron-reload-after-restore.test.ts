// =============================================================
// batch 96 — 备份恢复后 cron 旧内存回写覆盖恢复数据(数据安全)
// restoreFromZip 替换 cron.user.json 后只 reload settings(batch60),
// cronService 仍持旧任务:任何 toggle/add 或退出 flush 把旧任务写回,
// 覆盖刚恢复的文件,旧定时器还继续触发。
// 契约: ①cronService.reloadUserTasksFromDisk 清挂起写盘+清旧用户任务
// (含调度)+按盘重建;②restoreFromZip 恢复含 cron.user.json 时调用之。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const root = `${tmpBase}${sep}cron-reload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    tmpDir: root,
    userDataDir: `${root}${sep}userData`,
    eaaDataDir: `${root}${sep}eaa-data`,
    dbPath: `${root}${sep}workstation.db`,
    cronReload: vi.fn(async () => {}),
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
vi.mock('../../src/main/services/feishu-service', () => ({
  syncBitableNow: vi.fn(async () => ({ success: true })),
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { getDataDir: () => mocks.eaaDataDir, shutdown: vi.fn() },
}))
vi.mock('../../src/main/services/db-service', () => ({
  dbService: {
    getDbPath: () => mocks.dbPath,
    close: vi.fn(async () => {}),
    checkpointWal: vi.fn(() => true),
  },
}))
vi.mock('../../src/main/services/paths', () => ({
  getAppPaths: () => ({
    academicsDir: `${mocks.tmpDir}\\academics`,
    profilesDir: `${mocks.tmpDir}\\profiles`,
    gradingDir: `${mocks.tmpDir}\\grading`,
  }),
}))

import { cronService } from '../../src/main/services/cron-service'

const tasksFile = () => path.join(mocks.userDataDir, 'cron.user.json')

async function readDiskTasks(): Promise<Array<{ name: string }>> {
  const parsed = JSON.parse(await fsp.readFile(tasksFile(), 'utf-8')) as {
    tasks: Array<{ name: string }>
  }
  return parsed.tasks
}

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
  await fsp.mkdir(path.join(mocks.eaaDataDir, 'entities'), { recursive: true })
  await fsp.writeFile(
    path.join(mocks.userDataDir, 'settings.json'),
    JSON.stringify({ general: { theme: 'light' } }),
    'utf-8',
  )
  await fsp.writeFile(mocks.dbPath, Buffer.from([0x53, 0x51, 0x4c, 0x00, 0x01]))
})
afterAll(async () => {
  await cronService.shutdown().catch(() => {})
  await fsp.rm(mocks.tmpDir, { recursive: true, force: true }).catch(() => {})
})
beforeEach(async () => {
  for (const t of cronService.listTasks()) cronService.removeTask(t.id)
  await cronService.persistUserTasksNow()
})

describe('cronService.reloadUserTasksFromDisk — 恢复备份后一致性', () => {
  it('重载后任务表反映磁盘恢复值,旧任务不再存在', async () => {
    cronService.addTask({
      name: '旧任务',
      agentId: 'main',
      expression: '0 9 * * *',
      prompt: '旧',
      enabled: true,
      modelTier: 'low_cost',
    })
    await cronService.persistUserTasksNow()
    // 模拟 restoreFromZip 把恢复的任务文件写盘(绕过服务内存)
    await fsp.writeFile(
      tasksFile(),
      JSON.stringify({
        tasks: [
          {
            id: 'task-restored-1',
            name: '恢复任务',
            agentId: 'main',
            expression: '30 7 * * *',
            prompt: '恢复',
            enabled: true,
            modelTier: 'low_cost',
          },
        ],
      }),
      'utf-8',
    )
    const svc = cronService as unknown as { reloadUserTasksFromDisk?: () => Promise<void> }
    expect(typeof svc.reloadUserTasksFromDisk).toBe('function')
    await svc.reloadUserTasksFromDisk?.()
    const names = cronService.listTasks().map((t) => t.name)
    expect(names).toContain('恢复任务')
    expect(names).not.toContain('旧任务')
  })

  it('重载丢弃挂起的旧写盘,后续变更不覆盖恢复值', async () => {
    const oldId = cronService.addTask({
      name: '旧任务B',
      agentId: 'main',
      expression: '0 9 * * *',
      prompt: '旧',
      enabled: true,
      modelTier: 'low_cost',
    })
    await cronService.persistUserTasksNow()
    // 恢复前的挂起写盘(500ms 节流未到): toggle 旧任务
    cronService.toggleTask(oldId, false)
    // 恢复写盘
    await fsp.writeFile(
      tasksFile(),
      JSON.stringify({
        tasks: [
          {
            id: 'task-restored-2',
            name: '恢复任务B',
            agentId: 'main',
            expression: '30 7 * * *',
            prompt: '恢复',
            enabled: true,
            modelTier: 'low_cost',
          },
        ],
      }),
      'utf-8',
    )
    const svc = cronService as unknown as { reloadUserTasksFromDisk?: () => Promise<void> }
    await svc.reloadUserTasksFromDisk?.()
    // 模拟后续无关变更 → 写盘必须基于恢复值
    const restored = cronService.listTasks().find((t) => t.name === '恢复任务B')
    expect(restored).toBeTruthy()
    if (restored) cronService.toggleTask(restored.id, false)
    await cronService.persistUserTasksNow()
    const onDisk = await readDiskTasks()
    expect(onDisk.map((t) => t.name)).toEqual(['恢复任务B'])
  })
})

describe('restoreFromZip — 恢复含 cron.user.json 时重载定时服务', () => {
  it('恢复完成后调用 reloadUserTasksFromDisk', async () => {
    // 在 restore 链路里 mock cron-service(仅本 describe 用 doMock + 动态 import)
    vi.resetModules()
    vi.doMock('../../src/main/services/cron-service', () => ({
      cronService: { reloadUserTasksFromDisk: mocks.cronReload },
      isTooAggressiveCron: vi.fn(() => false),
    }))
    const { restoreFromZip } = await import('../../src/main/services/backup-service')
    const { createZip } = await import('../../src/main/utils/zip')
    const cronData = Buffer.from(
      JSON.stringify({
        tasks: [
          {
            id: 'task-zip-1',
            name: '包内任务',
            agentId: 'main',
            expression: '0 8 * * *',
            prompt: 'p',
            enabled: true,
            modelTier: 'low_cost',
          },
        ],
      }),
      'utf-8',
    )
    const zipBuf = createZip([
      { name: 'cron.user.json', data: cronData },
      {
        name: 'manifest.json',
        data: Buffer.from(
          JSON.stringify({
            app: 'education-advisor',
            appVersion: '0.1.0-test',
            formatVersion: 1,
            createdAt: new Date().toISOString(),
            files: [{ name: 'cron.user.json', size: cronData.length }],
          }),
          'utf-8',
        ),
      },
    ])
    const zipPath = path.join(mocks.tmpDir, 'restore-cron.zip')
    await fsp.writeFile(zipPath, zipBuf)
    mocks.cronReload.mockClear()
    await restoreFromZip(zipPath)
    expect(mocks.cronReload).toHaveBeenCalledTimes(1)
    vi.doUnmock('../../src/main/services/cron-service')
    vi.resetModules()
  })
})