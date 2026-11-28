// batch 53 — createBackup 热备 WAL 撕裂
// db/-wal/-shm 逐个 readFile 非一致快照,打开中的 WAL 库备份可能
// 恢复损坏。契约: 收集文件前先 checkpoint(TRUNCATE) 合并 WAL;
// 检查点失败不阻断备份(尽力而为)。

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tmpRoot = path.join(
  fileTmpDir(),
  `backup-wal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)
const userDataDir = path.join(tmpRoot, 'userData')
const dbPath = path.join(tmpRoot, 'workstation.db')

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return userDataDir
    throw new Error(`Unexpected path: ${name}`)
  }),
  getVersion: vi.fn(() => '0.1.0-test'),
  getDbPath: vi.fn(() => dbPath),
  checkpointWal: vi.fn(() => true),
  getDataDir: vi.fn(() => path.join(tmpRoot, 'eaa-data')),
  settingsFlush: vi.fn(async () => {}),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, getVersion: mocks.getVersion },
}))
vi.mock('../../src/main/services/db-service', () => ({
  dbService: { getDbPath: mocks.getDbPath, checkpointWal: mocks.checkpointWal },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { getDataDir: mocks.getDataDir },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { flush: mocks.settingsFlush },
}))
vi.mock('../../src/main/services/paths', () => ({
  getAppPaths: () => ({
    academicsDir: path.join(tmpRoot, 'academics'),
    profilesDir: path.join(tmpRoot, 'profiles'),
    gradingDir: path.join(tmpRoot, 'grading'),
  }),
}))

const { createBackup } = await import('../../src/main/services/backup-service')

beforeAll(async () => {
  await fsp.mkdir(userDataDir, { recursive: true })
  await fsp.writeFile(path.join(userDataDir, 'settings.json'), '{}', 'utf-8')
  await fsp.writeFile(dbPath, Buffer.from([0x53, 0x51, 0x4c, 0x00]))
})
afterAll(async () => {
  try {
    await fsp.rm(tmpRoot, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
})
beforeEach(() => {
  mocks.checkpointWal.mockClear()
  mocks.checkpointWal.mockReturnValue(true)
})

describe('createBackup — WAL 检查点', () => {
  it('备份收集前调用 checkpointWal 合并 WAL', async () => {
    const dest = path.join(tmpRoot, 'backup.zip')
    await createBackup(dest)
    expect(mocks.checkpointWal).toHaveBeenCalledTimes(1)
  })

  it('检查点失败不阻断备份(尽力而为)', async () => {
    mocks.checkpointWal.mockImplementation(() => {
      throw new Error('checkpoint busy')
    })
    const dest = path.join(tmpRoot, 'backup-fallback.zip')
    const result = await createBackup(dest)
    expect(result.files).toBeGreaterThan(0)
  })
})