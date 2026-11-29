// =============================================================
// batch 142 — 恢复仅含 cron.schedule-overrides.json 的备份不重载内存
// 缺陷: restoreFromZip 重载条件只看 cron.user.json(batch96)。源机器
// 从未创建用户任务时 cron.user.json 不存在,备份只含 overrides(batch98
// 加入收集);恢复后内存 scheduleOverrides/scheduleDeleted 仍是旧值,
// 退出 flush / 任何 toggle 把旧值写回覆盖恢复文件 → 已删自动任务复活、
// 已关提醒重新外发,重启也救不回。
// 契约: 恢复包含 cron.user.json 或 cron.schedule-overrides.json 任一
// 时都调用 reloadUserTasksFromDisk。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const root = `${tmpBase}${sep}backup-overrides-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    tmpDir: root,
    userDataDir: `${root}${sep}userData`,
    eaaDataDir: `${root}${sep}eaa-data`,
    dbPath: `${root}${sep}workstation.db`,
    cronReload: vi.fn(async () => {}),
    cronSettleWrites: vi.fn(async () => {}),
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
    // batch264: 恢复含 settings.json 时挂起 / 重开写盘闸门
    suspendWrites: vi.fn(),
    resumeWrites: vi.fn(),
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
vi.mock('../../src/main/services/cron-service', () => ({
  cronService: { reloadUserTasksFromDisk: mocks.cronReload, settleWrites: mocks.cronSettleWrites },
  isTooAggressiveCron: vi.fn(() => false),
}))

import { restoreFromZip } from '../../src/main/services/backup-service'
import { createZip } from '../../src/main/utils/zip'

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
  await fsp.rm(mocks.tmpDir, { recursive: true, force: true }).catch(() => {})
})

function zipWith(names: string[]): Buffer {
  const entries = names.map((name) => ({
    name,
    data: Buffer.from(JSON.stringify({ overrides: {}, deleted: [] }), 'utf-8'),
  }))
  return createZip([
    ...entries,
    {
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify({
          app: 'education-advisor',
          appVersion: '0.1.0-test',
          formatVersion: 1,
          createdAt: new Date().toISOString(),
          files: entries.map((e) => ({ name: e.name, size: e.data.length })),
        }),
        'utf-8',
      ),
    },
  ])
}

describe('restoreFromZip — 调度覆盖文件恢复后重载', () => {
  /** 含 cron 文件的恢复:替换之前先等在途写盘落定(batch228),然后才重载 */
  function expectSettleThenReload(): void {
    expect(mocks.cronSettleWrites).toHaveBeenCalledTimes(1)
    expect(mocks.cronReload).toHaveBeenCalledTimes(1)
    expect(mocks.cronSettleWrites.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.cronReload.mock.invocationCallOrder[0] as number,
    )
  }

  it('仅含 cron.schedule-overrides.json 也调用 reloadUserTasksFromDisk', async () => {
    const zipPath = path.join(mocks.tmpDir, 'restore-overrides-only.zip')
    await fsp.writeFile(zipPath, zipWith(['cron.schedule-overrides.json']))
    mocks.cronReload.mockClear()
    mocks.cronSettleWrites.mockClear()
    await restoreFromZip(zipPath)
    expectSettleThenReload()
  })

  it('含 cron.user.json 时仍重载(回归锚)', async () => {
    const zipPath = path.join(mocks.tmpDir, 'restore-user-tasks.zip')
    await fsp.writeFile(zipPath, zipWith(['cron.user.json']))
    mocks.cronReload.mockClear()
    mocks.cronSettleWrites.mockClear()
    await restoreFromZip(zipPath)
    expectSettleThenReload()
  })

  it('两者都不含时不重载(回归锚)', async () => {
    const zipPath = path.join(mocks.tmpDir, 'restore-settings-only.zip')
    await fsp.writeFile(zipPath, zipWith(['settings.json']))
    mocks.cronReload.mockClear()
    mocks.cronSettleWrites.mockClear()
    await restoreFromZip(zipPath)
    expect(mocks.cronReload).not.toHaveBeenCalled()
    // 不动 cron 的文件,就不必去等它的写盘(那会把整条定时任务链 import 进来)
    expect(mocks.cronSettleWrites).not.toHaveBeenCalled()
  })
})