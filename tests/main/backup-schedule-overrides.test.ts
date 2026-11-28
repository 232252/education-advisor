// =============================================================
// batch 98 — 备份白名单漏 cron.schedule-overrides.json
// 教师禁用/删除自动任务(agent-schedule-*)的覆盖存于该文件,
// createBackup 不收集、mapEntryToTarget 不认 → 恢复备份后覆盖丢失:
// 已删的自动任务被 yaml sync 重建、已关的自动提醒重新启用外发。
// 契约: ① createBackup 含该条目;② 恢复含该条目的 zip 落回 userData。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpRoot = path.join(
  fileTmpDir(),
  `backup-overrides-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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
    getSettings: vi.fn(() => ({ backup: { enabled: false } })),
    update: vi.fn(),
    flush: vi.fn(async () => {}),
    reloadFromDisk: vi.fn(),
  },
}))

const { createBackup, restoreFromZip } = await import('../../src/main/services/backup-service')
const { createZip, readZipFile } = await import('../../src/main/utils/zip')

const OVERRIDES = 'cron.schedule-overrides.json'
const overridesPayload = JSON.stringify({
  enabled: { 'agent-schedule-weekly': false },
  deleted: ['agent-schedule-daily'],
  savedAt: 1,
})

beforeAll(async () => {
  await fsp.mkdir(userDataDir, { recursive: true })
  await fsp.mkdir(eaaDataDir, { recursive: true })
  await fsp.writeFile(path.join(userDataDir, 'settings.json'), '{}', 'utf-8')
  await fsp.writeFile(path.join(userDataDir, OVERRIDES), overridesPayload, 'utf-8')
  await fsp.writeFile(path.join(eaaDataDir, 'entities.json'), '{"entities":{}}', 'utf-8')
})
afterAll(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
})

describe('backup — 自动任务覆盖文件', () => {
  it('createBackup 收集 cron.schedule-overrides.json', async () => {
    const dest = path.join(tmpRoot, 'b1.zip')
    await createBackup(dest)
    const entries = await readZipFile(dest)
    const hit = entries.find((e) => e.name === OVERRIDES)
    expect(hit).toBeTruthy()
    expect(hit?.data.toString('utf-8')).toBe(overridesPayload)
  })

  it('恢复含覆盖文件的 zip 落回 userData(不抛 unknown entry)', async () => {
    // 先删掉运行时文件模拟"恢复前丢失"
    await fsp.rm(path.join(userDataDir, OVERRIDES), { force: true })
    const zipPath = path.join(tmpRoot, 'restore.zip')
    const files = [{ name: OVERRIDES, size: Buffer.byteLength(overridesPayload) }]
    const manifest = Buffer.from(
      JSON.stringify({
        app: 'education-advisor',
        appVersion: '0.1.0-test',
        formatVersion: 1,
        createdAt: new Date().toISOString(),
        files,
      }),
      'utf-8',
    )
    const zipBuf = createZip([
      { name: 'manifest.json', data: manifest },
      { name: OVERRIDES, data: Buffer.from(overridesPayload, 'utf-8') },
    ])
    await fsp.writeFile(zipPath, zipBuf)
    await restoreFromZip(zipPath)
    const restored = await fsp.readFile(path.join(userDataDir, OVERRIDES), 'utf-8')
    expect(restored).toBe(overridesPayload)
  })
})
