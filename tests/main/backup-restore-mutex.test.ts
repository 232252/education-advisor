// =============================================================
// batch 74 — 备份恢复与自动备份须互斥(数据安全)
// 缺陷: restoreFromZip 全程无锁,runAutoBackupOnce 的 autoRunning 只防
// 自动备份自重叠。恢复逐文件替换期间自动备份触发 → createBackup 读到
// 新旧混合文件产出撕裂备份;且 settingsService.update('backup.lastAutoAt')
// 用旧内存节流写盘覆盖刚恢复的设置。契约: 恢复期间自动备份跳过。
// 构造: mock dbService.close 挂起恢复于替换前,期间跑自动备份,断言其跳过。
// =============================================================

import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tmpRoot = path.join(
  os.tmpdir(),
  `backup-mutex-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)
const userDataDir = path.join(tmpRoot, 'userData')
const eaaDataDir = path.join(tmpRoot, 'eaa-data')
const dbPath = path.join(tmpRoot, 'workstation.db')

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return userDataDir
    throw new Error(`Unexpected path: ${name}`)
  }),
  getVersion: vi.fn(() => '0.1.0-test'),
  getDbPath: vi.fn(() => dbPath),
  dbClose: vi.fn(async () => {}),
  checkpointWal: vi.fn(() => true),
  eaaShutdown: vi.fn(() => {}),
  getDataDir: vi.fn(() => eaaDataDir),
  settingsGet: vi.fn(),
  settingsUpdate: vi.fn(),
  settingsFlush: vi.fn(async () => {}),
  settingsReload: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, getVersion: mocks.getVersion },
}))
vi.mock('../../src/main/services/db-service', () => ({
  dbService: {
    getDbPath: mocks.getDbPath,
    close: mocks.dbClose,
    checkpointWal: mocks.checkpointWal,
  },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { getDataDir: mocks.getDataDir, shutdown: mocks.eaaShutdown },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: mocks.settingsGet,
    update: mocks.settingsUpdate,
    flush: mocks.settingsFlush,
    reloadFromDisk: mocks.settingsReload,
  },
}))

const { createBackup, restoreFromZip, runAutoBackupOnce } = await import(
  '../../src/main/services/backup-service'
)
const { createZip } = await import('../../src/main/utils/zip')

async function seedWorkspace(): Promise<void> {
  await fsp.rm(tmpRoot, { recursive: true, force: true })
  await fsp.mkdir(userDataDir, { recursive: true })
  await fsp.mkdir(path.join(eaaDataDir, 'entities'), { recursive: true })
  await fsp.mkdir(path.join(eaaDataDir, 'events'), { recursive: true })
  await fsp.writeFile(path.join(userDataDir, 'settings.json'), JSON.stringify({ general: { theme: 'light' } }), 'utf-8')
  await fsp.writeFile(path.join(userDataDir, 'cron-logs.jsonl'), '{"n":1}\n', 'utf-8')
  await fsp.writeFile(path.join(userDataDir, 'cron.user.json'), '[]', 'utf-8')
  await fsp.writeFile(path.join(eaaDataDir, 'entities', 'entities.json'), JSON.stringify({ version: '1.0', base_score: 100, entities: { 张三: {} } }), 'utf-8')
  await fsp.writeFile(path.join(eaaDataDir, 'events', 'events.jsonl'), 'evt-1\n', 'utf-8')
  await fsp.writeFile(dbPath, Buffer.from([0x53, 0x51, 0x4c, 0x00, 0x01]))
}

function makeBackupZip(): Buffer {
  const settings = Buffer.from(JSON.stringify({ general: { theme: 'dark' }, backup: { keep: 7 } }), 'utf-8')
  const entities = Buffer.from(JSON.stringify({ version: '1.0', base_score: 100, entities: { 李四: {} } }), 'utf-8')
  return createZip([
    { name: 'settings.json', data: settings },
    { name: 'eaa-data/entities/entities.json', data: entities },
    {
      name: 'manifest.json',
      data: Buffer.from(JSON.stringify({
        app: 'education-advisor',
        appVersion: '0.1.0-test',
        formatVersion: 1,
        createdAt: new Date().toISOString(),
        files: [
          { name: 'settings.json', size: settings.length },
          { name: 'eaa-data/entities/entities.json', size: entities.length },
        ],
      }), 'utf-8'),
    },
  ])
}

beforeAll(async () => {
  await seedWorkspace()
})
afterAll(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
})
beforeEach(() => {
  vi.clearAllMocks()
  mocks.settingsGet.mockReturnValue({ backup: { keep: 7, autoEnabled: true } })
  mocks.dbClose.mockResolvedValue(undefined)
})

describe('restoreFromZip / runAutoBackupOnce — 互斥', () => {
  it('恢复在途时自动备份跳过(不产出撕裂备份/不覆盖设置)', async () => {
    const zipPath = path.join(tmpRoot, 'restore.zip')
    await fsp.writeFile(zipPath, makeBackupZip())

    // 恢复挂在 dbService.close(替换文件之前),模拟恢复在途
    let releaseClose!: () => void
    const closeGate = new Promise<void>((r) => { releaseClose = r })
    let closeEntered!: () => void
    const closeEnteredP = new Promise<void>((r) => { closeEntered = r })
    mocks.dbClose.mockImplementation(async () => {
      closeEntered()
      await closeGate
    })

    const restoreP = restoreFromZip(zipPath)
    await closeEnteredP // 恢复已进入在途(安全备份已建,尚未替换文件)

    // 恢复在途期间触发自动备份 — 必须跳过
    const autoResult = await runAutoBackupOnce()
    expect(autoResult).toBeNull()
    // 不得写设置节流值(防旧内存覆盖恢复值)
    expect(mocks.settingsUpdate).not.toHaveBeenCalled()

    releaseClose()
    const result = await restoreP
    expect(result.restoredFiles).toBe(2)
    // 恢复完成后设置确为恢复值
    const settings = JSON.parse(await fsp.readFile(path.join(userDataDir, 'settings.json'), 'utf-8'))
    expect(settings.general.theme).toBe('dark')
  })

  it('恢复完成后自动备份恢复正常(回归锚)', async () => {
    const zipPath = path.join(tmpRoot, 'restore2.zip')
    await fsp.writeFile(zipPath, makeBackupZip())
    await restoreFromZip(zipPath)
    const autoResult = await runAutoBackupOnce()
    expect(autoResult).not.toBeNull()
    expect(mocks.settingsUpdate).toHaveBeenCalledWith('backup.lastAutoAt', expect.any(Number))
  })

  it('无恢复时自动备份照常(回归锚)', async () => {
    const autoResult = await runAutoBackupOnce()
    expect(autoResult).not.toBeNull()
  })
})