// =============================================================
// batch 171 — 恢复中途失败:别让教师面对"新旧混合数据 + 一句泛化报错"
//
// 缺陷:restoreFromZip 逐个文件 atomicWrite 替换。任一文件写入失败(磁盘满/
// 文件被占用/权限)时抛原始错误,而此时:① 前面已替换成功的文件已是恢复包
// 内容,后面仍是旧数据 —— 磁盘处于新旧混合状态;② settings/cron 的内存重建
// 都被跳过;③ 教师只看到 "EBUSY/ENOSPC" 这类泛化文案,不知道恢复前的安全
// 备份在哪,也不知道该重启。
//
// 契约:中途失败的错误必须说明"数据可能新旧混合 + 安全备份绝对路径 + 需重启",
// 让教师/运维能一条命令回退。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const root = `${tmpBase}${sep}restore-partial-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return { root, userData: `${root}${sep}userData`, eaaData: `${root}${sep}eaa`, writes: 0 }
})

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return mocks.userData
      if (name === 'appData') return mocks.userData
      throw new Error(`Unexpected path: ${name}`)
    },
    getVersion: () => '0.1.0-test',
    isPackaged: false,
  },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('../../src/main/services/db-service', () => ({
  dbService: { close: vi.fn(async () => {}), checkpointWal: vi.fn(() => true), getDbPath: () => path.join(mocks.userData, 'workstation.db') },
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

// 第二次写入开始抛错,模拟磁盘满/文件被占用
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

vi.mock('../../src/main/utils/atomic-write', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/main/utils/atomic-write')>()
  return {
    ...mod,
    atomicWrite: async (file: string, data: string | Uint8Array) => {
      mocks.writes += 1
      if (mocks.writes >= 2) throw new Error('ENOSPC: no space left on device')
      return mod.atomicWrite(file, data)
    },
  }
})

const { restoreFromZip } = await import('../../src/main/services/backup-service')
const { createZip } = await import('../../src/main/utils/zip')

function backupZip(): Buffer {
  const settings = Buffer.from(JSON.stringify({ general: { theme: 'light' } }))
  const cron = Buffer.from(JSON.stringify({ tasks: [] }))
  return createZip([
    { name: 'settings.json', data: settings },
    { name: 'cron.user.json', data: cron },
    {
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify({
          app: 'education-advisor',
          appVersion: '0.1.0-test',
          formatVersion: 1,
          createdAt: new Date().toISOString(),
          files: [
            { name: 'settings.json', size: settings.length },
            { name: 'cron.user.json', size: cron.length },
          ],
        }),
      ),
    },
  ])
}

beforeAll(async () => {
  await fsp.mkdir(mocks.userData, { recursive: true })
  await fsp.mkdir(mocks.eaaData, { recursive: true })
  // 安全备份需要至少一份可备份数据(settings.json)才不早退
  await fsp.writeFile(path.join(mocks.userData, 'settings.json'), JSON.stringify({ general: {} }))
  await fsp.writeFile(path.join(mocks.userData, 'cron.user.json'), JSON.stringify({ tasks: [] }))
})
afterAll(async () => {
  await fsp.rm(mocks.root, { recursive: true, force: true }).catch(() => {})
})

describe('restoreFromZip — 中途失败的可恢复性', () => {
  it('错误文案含"新旧混合 + 安全备份绝对路径 + 需重启"', async () => {
    const zipPath = path.join(mocks.root, 'backup.zip')
    await fsp.writeFile(zipPath, backupZip())
    mocks.writes = 0

    let message = ''
    try {
      await restoreFromZip(zipPath)
      throw new Error('应当失败')
    } catch (err) {
      message = err instanceof Error ? err.message : String(err)
    }

    expect(message).toContain('新旧混合')
    expect(message).toContain('安全备份已保存到')
    expect(message).toContain('pre-restore-')
    expect(message).toContain('请重启')
    // 安全备份文件必须真实存在(否则文案里的路径是空头支票)
    const backupPath = message.match(/安全备份已保存到: (.+)/)?.[1]?.trim() ?? ''
    expect(backupPath).toBeTruthy()
    await expect(fsp.stat(backupPath)).resolves.toBeTruthy()
  })
})
