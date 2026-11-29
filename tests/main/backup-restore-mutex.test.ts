// =============================================================
// batch 180 — 备份产出与备份恢复互斥(恢复中仍能"立即备份",产出一致性可疑的包)
//
// 缺陷:backup-service 只有 `restoring` 标志挡住"二次恢复",没挡"恢复期间
// 创建备份"。恢复是逐文件 atomicWrite 替换的 —— 恢复窗口里:
//   1. 教师点「立即备份」→ 读到"新旧混合"的文件集合,产出一个自己都不敢用的
//      备份包,且它会进 backups/ 参与保留策略(甚至挤掉真正健康的旧备份);
//   2. 自动备份定时任务(suspendCronWrites 只暂停**写盘**,不暂停任务执行)在
//      恢复窗口到点 → 同样读到混合数据。
// 反向也成立:创建备份期间发起恢复,zip 写到一半的文件被替换 → 损坏包/半份恢复。
//
// 契约:备份产出与恢复同一时刻只能有一个;任一在途时另一方明确拒绝并说明原因。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const root = `${tmpBase}${sep}backup-mutex-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    root,
    userData: `${root}${sep}userData`,
    eaaData: `${root}${sep}eaa`,
    /** 原子写闸门:让"备份/恢复"停在在途状态 */
    gateWritesFrom: Number.POSITIVE_INFINITY,
    writeCount: 0,
    writeGate: { promise: Promise.resolve(), release: () => {} } as {
      promise: Promise<void>
      release: () => void
    },
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? mocks.userData : `/tmp/${name}`),
    getVersion: () => '0.1.0-test',
    isPackaged: false,
  },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('../../src/main/services/db-service', () => ({
  dbService: {
    close: vi.fn(async () => {}),
    checkpointWal: vi.fn(() => true),
    getDbPath: () => path.join(mocks.userData, 'workstation.db'),
  },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { shutdown: vi.fn(), getDataDir: () => mocks.eaaData },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    reloadFromDisk: vi.fn(),
    // batch264: 恢复含 settings.json 时挂起 / 重开写盘闸门
    suspendWrites: vi.fn(),
    resumeWrites: vi.fn(),
    flush: vi.fn(async () => {}),
    update: vi.fn(),
    getSettings: () => ({ backup: { keep: 7 } }),
  },
}))
vi.mock('../../src/main/services/paths', () => ({
  getAppPaths: () => ({
    dbPath: path.join(mocks.userData, 'workstation.db'),
    eaaDataDir: mocks.eaaData,
    academicsDir: path.join(mocks.root, 'academics'),
    profilesDir: path.join(mocks.root, 'profiles'),
    gradingDir: path.join(mocks.root, 'grading'),
    memoryDir: path.join(mocks.root, 'memory'),
    userSkillsDir: path.join(mocks.root, 'skills'),
  }),
}))
// 原子写可 gate:让 createBackup / restore 停在"在途"状态
vi.mock('../../src/main/utils/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/utils/atomic-write')>()
  return {
    ...actual,
    atomicWrite: async (file: string, data: string | Uint8Array) => {
      mocks.writeCount += 1
      if (mocks.writeCount >= mocks.gateWritesFrom) await mocks.writeGate.promise
      return actual.atomicWrite(file, data)
    },
  }
})

const { createBackup, restoreFromZip } = await import('../../src/main/services/backup-service')
const { createZip } = await import('../../src/main/utils/zip')

function validBackupZip(): Buffer {
  const settings = Buffer.from(JSON.stringify({ general: {} }))
  return createZip([
    { name: 'settings.json', data: settings },
    {
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify({
          app: 'education-advisor',
          appVersion: '0.1.0-test',
          formatVersion: 1,
          createdAt: new Date().toISOString(),
          files: [{ name: 'settings.json', size: settings.length }],
        }),
      ),
    },
  ])
}

function deferred() {
  let release!: () => void
  const promise = new Promise<void>((r) => {
    release = r
  })
  return { promise, release }
}

beforeAll(async () => {
  await fsp.mkdir(mocks.userData, { recursive: true })
  await fsp.mkdir(mocks.eaaData, { recursive: true })
  await fsp.writeFile(path.join(mocks.userData, 'settings.json'), JSON.stringify({ general: {} }))
})
afterAll(async () => {
  await fsp.rm(mocks.root, { recursive: true, force: true }).catch(() => {})
})
beforeEach(() => {
  mocks.writeCount = 0
  mocks.gateWritesFrom = Number.POSITIVE_INFINITY
})

describe('备份产出 × 恢复 互斥', () => {
  it('备份在途时恢复:明确拒绝(不在半份数据上做恢复)', async () => {
    const gate = deferred()
    mocks.writeGate = gate
    mocks.gateWritesFrom = 1 // createBackup 的落盘(备份 zip)挂起
    const backingUp = createBackup(path.join(mocks.root, 'auto.zip'))
    await new Promise((r) => setTimeout(r, 20))

    const zipPath = path.join(mocks.root, 'restore-src.zip')
    await fsp.writeFile(zipPath, validBackupZip())

    const outcome = await Promise.race([
      restoreFromZip(zipPath).then(
        () => 'resolved',
        (e: unknown) => `rejected:${e instanceof Error ? e.message : String(e)}`,
      ),
      new Promise<string>((r) => setTimeout(() => r('pending'), 300)),
    ])

    gate.release()
    await backingUp
    expect(outcome).toContain('正在创建备份')
  })

  it('恢复在途时创建备份:明确拒绝(不把新旧混合文件打进包)', async () => {
    const gate = deferred()
    mocks.writeGate = gate
    // 第 1 次写是恢复前的安全备份;从第 2 次(替换 settings.json)开始挂起,
    // 让恢复停在"已关库、正在逐文件替换"的窗口里。
    mocks.gateWritesFrom = 2
    const zipPath = path.join(mocks.root, 'restore-src2.zip')
    await fsp.writeFile(zipPath, validBackupZip())
    const restoring = restoreFromZip(zipPath).catch((e: unknown) => e)
    await new Promise((r) => setTimeout(r, 20))

    const outcome = await Promise.race([
      createBackup(path.join(mocks.root, 'manual.zip')).then(
        () => 'resolved',
        (e: unknown) => `rejected:${e instanceof Error ? e.message : String(e)}`,
      ),
      new Promise<string>((r) => setTimeout(() => r('pending'), 300)),
    ])

    gate.release()
    await restoring
    expect(outcome).toContain('正在恢复备份')
  })

  it('串行先备份后恢复:互不影响(回归锚)', async () => {
    mocks.gateWritesFrom = Number.POSITIVE_INFINITY
    const backupPath = path.join(mocks.root, 'ok.zip')
    await expect(createBackup(backupPath)).resolves.toBeTruthy()
    await expect(restoreFromZip(backupPath)).resolves.toBeTruthy()
  })
})
