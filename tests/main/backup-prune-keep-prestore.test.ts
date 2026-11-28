// =============================================================
// batch 79 — 自动备份修剪不得删掉恢复前安全备份(数据安全)
// 缺陷: listAutoBackups 含 kind:pre-restore 参与排序,pruneBackups
// 按 mtime 逐出最旧 — pre-restore 是恢复失败时唯一兜底,默认 keep=7
// 每日备份,7 天后安全网被自动删除,用户恢复坏备份后再无回退手段。
// 契约: 修剪排除 pre-restore(只逐出 auto-*),安全网保留。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpRoot = path.join(
  fileTmpDir(),
  `backup-prune-pre-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)
const userDataDir = path.join(tmpRoot, 'userData')

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return userDataDir
    throw new Error(`Unexpected path: ${name}`)
  }),
}))
vi.mock('electron', () => ({ app: { getPath: mocks.getPath, getVersion: () => '0.1.0' } }))
vi.mock('../../src/main/services/db-service', () => ({
  dbService: { getDbPath: () => '', close: vi.fn(), checkpointWal: vi.fn() },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { getDataDir: () => path.join(tmpRoot, 'eaa'), shutdown: vi.fn() },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: () => ({ backup: { keep: 3 } }),
    update: vi.fn(),
    flush: vi.fn(async () => {}),
    reloadFromDisk: vi.fn(),
  },
}))

const { pruneBackups, listAutoBackups } = await import('../../src/main/services/backup-service')

const backupsDir = () => path.join(userDataDir, 'backups')

async function seedZip(name: string, ageSec: number): Promise<void> {
  const p = path.join(backupsDir(), name)
  await fsp.writeFile(p, 'zip-content')
  const t = new Date(Date.now() - ageSec * 1000)
  await fsp.utimes(p, t, t)
}

beforeAll(async () => {
  await fsp.mkdir(backupsDir(), { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
})

describe('pruneBackups — 保护恢复前安全备份', () => {
  it('pre-restore 最旧也不被逐出,只修剪 auto-*', async () => {
    // 1 个旧 pre-restore(最旧) + 5 个新 auto
    await seedZip('pre-restore-20260101-000000.zip', 1000)
    for (let i = 0; i < 5; i++) {
      await seedZip(`auto-${i}.zip`, 100 - i * 10)
    }
    await pruneBackups(3)
    const list = await listAutoBackups()
    const names = list.map((b) => b.fileName)
    // pre-restore 必须保留
    expect(names).toContain('pre-restore-20260101-000000.zip')
    // auto 只保留最新 3 份
    expect(names.filter((n) => n.startsWith('auto-'))).toEqual(['auto-4.zip', 'auto-3.zip', 'auto-2.zip'])
  })

  it('纯 auto 备份修剪行为不变(回归锚)', async () => {
    await fsp.rm(backupsDir(), { recursive: true, force: true })
    await fsp.mkdir(backupsDir(), { recursive: true })
    for (let i = 0; i < 5; i++) {
      await seedZip(`auto-${i}.zip`, 100 - i * 10)
    }
    const removed = await pruneBackups(3)
    expect(removed).toBe(2)
    const list = await listAutoBackups()
    expect(list.map((b) => b.fileName)).toEqual(['auto-4.zip', 'auto-3.zip', 'auto-2.zip'])
  })
})