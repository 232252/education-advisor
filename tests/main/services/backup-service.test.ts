// =============================================================
// backup-service 测试 — 备份打包/恢复 round-trip / manifest 校验 /
// 条目白名单拒绝 / 备份列表与清理 / deleteAutoBackup 路径安全
// electron / db-service / eaa-bridge / settings-service 全部 mock,
// 文件系统用真实临时目录(覆盖真实读写语义)。
// =============================================================

import { fileTmpDir } from '../helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tmpRoot = path.join(
  fileTmpDir(),
  `backup-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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
  eaaShutdown: vi.fn(() => {}),
  getDataDir: vi.fn(() => eaaDataDir),
  settingsGet: vi.fn(),
  settingsUpdate: vi.fn(),
  settingsFlush: vi.fn(async () => {}),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, getVersion: mocks.getVersion },
}))

vi.mock('../../../src/main/services/db-service', () => ({
  dbService: { getDbPath: mocks.getDbPath, close: mocks.dbClose },
}))

vi.mock('../../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { getDataDir: mocks.getDataDir, shutdown: mocks.eaaShutdown },
}))

vi.mock('../../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: mocks.settingsGet,
    update: mocks.settingsUpdate,
    flush: mocks.settingsFlush,
    // batch60: restoreFromZip 恢复含 settings.json 时重载内存缓存
    reloadFromDisk: vi.fn(),
    // batch264: 恢复含 settings.json 时挂起 / 重开写盘闸门
    suspendWrites: vi.fn(),
    resumeWrites: vi.fn(),
  },
}))

const {
  createBackup,
  deleteAutoBackup,
  isAutoBackupDue,
  listAutoBackups,
  pruneBackups,
  restoreFromZip,
  runAutoBackupOnce,
  validateManifest,
} = await import('../../../src/main/services/backup-service')
const { createZip } = await import('../../../src/main/utils/zip')

async function seedWorkspace(): Promise<void> {
  await fsp.rm(tmpRoot, { recursive: true, force: true })
  await fsp.mkdir(userDataDir, { recursive: true })
  await fsp.mkdir(path.join(eaaDataDir, 'entities'), { recursive: true })
  await fsp.mkdir(path.join(eaaDataDir, 'events'), { recursive: true })

  await fsp.writeFile(
    path.join(userDataDir, 'settings.json'),
    JSON.stringify({ general: { theme: 'light' } }),
    'utf-8',
  )
  await fsp.writeFile(path.join(userDataDir, 'cron-logs.jsonl'), '{"n":1}\n', 'utf-8')
  await fsp.writeFile(path.join(userDataDir, 'cron.user.json'), '[]', 'utf-8')
  await fsp.writeFile(
    path.join(eaaDataDir, 'entities', 'entities.json'),
    JSON.stringify({ version: '1.0', base_score: 100, entities: { 张三: {} } }),
    'utf-8',
  )
  await fsp.writeFile(path.join(eaaDataDir, 'events', 'events.jsonl'), 'evt-1\nevt-2\n', 'utf-8')
  await fsp.writeFile(path.join(eaaDataDir, '.lock'), 'lock', 'utf-8')
  await fsp.writeFile(dbPath, Buffer.from([0x53, 0x51, 0x4c, 0x00, 0x01]))
  await fsp.writeFile(`${dbPath}-wal`, Buffer.from('wal-data'))
}

function makeManifest(files: Array<{ name: string; size: number }>): Buffer {
  return Buffer.from(
    JSON.stringify({
      app: 'education-advisor',
      appVersion: '0.1.0-test',
      formatVersion: 1,
      createdAt: new Date().toISOString(),
      files,
    }),
    'utf-8',
  )
}

describe('validateManifest', () => {
  it('合法 manifest 通过', () => {
    const m = validateManifest(JSON.parse(makeManifest([{ name: 'a', size: 1 }]).toString('utf-8')))
    expect(m.app).toBe('education-advisor')
    expect(m.formatVersion).toBe(1)
  })

  it('非本应用备份拒绝', () => {
    expect(() => validateManifest({ app: 'other-app', formatVersion: 1, files: [] })).toThrow(
      'not an education-advisor backup',
    )
  })

  it('不支持的格式版本拒绝', () => {
    expect(() =>
      validateManifest({ app: 'education-advisor', formatVersion: 99, files: [] }),
    ).toThrow('unsupported backup format version')
  })

  it('缺 files 数组拒绝', () => {
    expect(() => validateManifest({ app: 'education-advisor', formatVersion: 1 })).toThrow(
      'manifest.files missing',
    )
  })
})

describe('isAutoBackupDue', () => {
  it('从未备份 → 到期', () => {
    expect(isAutoBackupDue(undefined, 24)).toBe(true)
    expect(isAutoBackupDue(0, 24)).toBe(true)
  })

  it('未到间隔 → 未到期', () => {
    expect(isAutoBackupDue(Date.now() - 3600_000, 24)).toBe(false)
  })

  it('超过间隔 → 到期', () => {
    expect(isAutoBackupDue(Date.now() - 25 * 3600_000, 24)).toBe(true)
  })

  // 防呆: intervalHours=-5/0/NaN 类型合法但语义非法 —
  // 负数/0 使比较恒真(每小时备份+修剪),NaN 使比较恒假(永不备份)。
  // 非法间隔必须回退默认 24h,而不是按脏值计算。
  it.each([[-5], [0], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    '非法间隔 %j 回退默认 24h',
    (bad) => {
      expect(isAutoBackupDue(Date.now() - 3600_000, bad)).toBe(false)
      expect(isAutoBackupDue(Date.now() - 25 * 3600_000, bad)).toBe(true)
    },
  )

  it('小数间隔合法生效(0.5h)', () => {
    expect(isAutoBackupDue(Date.now() - 31 * 60_000, 0.5)).toBe(true)
    expect(isAutoBackupDue(Date.now() - 29 * 60_000, 0.5)).toBe(false)
  })
})

describe('createBackup / restoreFromZip', () => {
  beforeAll(seedWorkspace)

  it('createBackup 打包白名单文件(排除 .lock)并写入 manifest', async () => {
    const dest = path.join(tmpRoot, 'backup.zip')
    const result = await createBackup(dest)

    expect(result.files).toBeGreaterThan(0)
    const stat = await fsp.stat(dest)
    expect(stat.size).toBeGreaterThan(0)

    const { readZipFile } = await import('../../../src/main/utils/zip')
    const entries = await readZipFile(dest)
    const names = entries.map((e) => e.name)
    expect(names).toContain('manifest.json')
    expect(names).toContain('settings.json')
    expect(names).toContain('cron-logs.jsonl')
    expect(names).toContain('cron.user.json')
    expect(names).toContain('workstation.db')
    expect(names).toContain('workstation.db-wal')
    expect(names).toContain('eaa-data/entities/entities.json')
    expect(names).toContain('eaa-data/events/events.jsonl')
    // .lock 是运行时锁文件,必须排除
    expect(names).not.toContain('eaa-data/.lock')

    const manifest = JSON.parse(
      entries.find((e) => e.name === 'manifest.json')!.data.toString('utf-8'),
    )
    expect(manifest.app).toBe('education-advisor')
    expect(manifest.formatVersion).toBe(1)
    expect(manifest.files.length).toBe(result.files)
  })

  it('restoreFromZip 恢复被修改的数据(含中文内容)', async () => {
    const dest = path.join(tmpRoot, 'backup.zip')

    // 模拟数据被破坏
    const entitiesPath = path.join(eaaDataDir, 'entities', 'entities.json')
    await fsp.writeFile(entitiesPath, 'CORRUPTED', 'utf-8')

    const result = await restoreFromZip(dest)
    expect(result.restoredFiles).toBeGreaterThan(0)
    expect(result.safetyBackupPath).toContain('pre-restore-')

    // 数据已恢复
    const restored = JSON.parse(await fsp.readFile(entitiesPath, 'utf-8'))
    expect(restored.entities).toHaveProperty('张三')
    // db/EAA 持有者在替换文件前被关闭
    expect(mocks.dbClose).toHaveBeenCalled()
    expect(mocks.eaaShutdown).toHaveBeenCalled()
  })

  it('无 manifest 的 zip 拒绝恢复', async () => {
    const evil = path.join(tmpRoot, 'no-manifest.zip')
    const zipBuf = createZip([{ name: 'settings.json', data: Buffer.from('{}', 'utf-8') }])
    await fsp.writeFile(evil, zipBuf)
    await expect(restoreFromZip(evil)).rejects.toThrow('manifest.json not found')
  })

  it('伪造 app 标识的 manifest 拒绝恢复', async () => {
    const evil = path.join(tmpRoot, 'wrong-app.zip')
    const zipBuf = createZip([
      {
        name: 'manifest.json',
        data: Buffer.from(
          JSON.stringify({ app: 'other', appVersion: '1', formatVersion: 1, createdAt: '', files: [] }),
          'utf-8',
        ),
      },
      { name: 'settings.json', data: Buffer.from('{}', 'utf-8') },
    ])
    await fsp.writeFile(evil, zipBuf)
    await expect(restoreFromZip(evil)).rejects.toThrow('not an education-advisor backup')
  })

  it('包含未知条目的 zip 拒绝恢复(zip-slip 白名单)', async () => {
    const evil = path.join(tmpRoot, 'evil-entry.zip')
    const zipBuf = createZip([
      { name: 'manifest.json', data: makeManifest([]) },
      { name: 'evil/evil.txt', data: Buffer.from('x', 'utf-8') },
    ])
    await fsp.writeFile(evil, zipBuf)
    await expect(restoreFromZip(evil)).rejects.toThrow('unknown backup entry: evil/evil.txt')
  })
})

describe('listAutoBackups / deleteAutoBackup / pruneBackups', () => {
  const backupsDir = () => path.join(userDataDir, 'backups')

  beforeEach(async () => {
    await fsp.rm(backupsDir(), { recursive: true, force: true })
    await fsp.mkdir(backupsDir(), { recursive: true })
  })

  it('listAutoBackups 按时间倒序,识别 pre-restore 类型', async () => {
    const dir = backupsDir()
    await fsp.writeFile(path.join(dir, 'auto-1.zip'), 'aaa')
    await fsp.writeFile(path.join(dir, 'auto-2.zip'), 'bbb')
    await fsp.writeFile(path.join(dir, 'pre-restore-1.zip'), 'ccc')
    await fsp.writeFile(path.join(dir, 'not-a-zip.txt'), 'ddd')

    // 保证 mtime 顺序
    const now = Date.now()
    await fsp.utimes(path.join(dir, 'auto-1.zip'), new Date(now - 3000), new Date(now - 3000))
    await fsp.utimes(path.join(dir, 'auto-2.zip'), new Date(now - 2000), new Date(now - 2000))
    await fsp.utimes(path.join(dir, 'pre-restore-1.zip'), new Date(now - 1000), new Date(now - 1000))

    const list = await listAutoBackups()
    expect(list.map((b) => b.fileName)).toEqual(['pre-restore-1.zip', 'auto-2.zip', 'auto-1.zip'])
    expect(list[0].kind).toBe('pre-restore')
    expect(list[1].kind).toBe('auto')
  })

  it('deleteAutoBackup 拒绝路径穿越/非法文件名', async () => {
    await expect(deleteAutoBackup('../evil.zip')).rejects.toThrow('invalid backup file name')
    await expect(deleteAutoBackup('a/b.zip')).rejects.toThrow('invalid backup file name')
    await expect(deleteAutoBackup('notzip.txt')).rejects.toThrow('not a backup zip')
  })

  it('pruneBackups 只保留最新 keep 份', async () => {
    const dir = backupsDir()
    for (let i = 0; i < 5; i++) {
      const p = path.join(dir, `auto-${i}.zip`)
      await fsp.writeFile(p, `content-${i}`)
      const t = new Date(Date.now() - (10 - i) * 1000)
      await fsp.utimes(p, t, t)
    }
    const removed = await pruneBackups(3)
    expect(removed).toBe(2)
    const list = await listAutoBackups()
    expect(list.length).toBe(3)
    // 保留的是最新的
    expect(list.map((b) => b.fileName)).toEqual(['auto-4.zip', 'auto-3.zip', 'auto-2.zip'])
  })

  // 防呆(数据丢失级): NaN < 1 为 false → slice(NaN) 从头切 → 清空全部备份。
  // settings.json 的 backup.keep 经 ?? 只挡 null/undefined,损坏值 NaN 会直达这里。
  it('pruneBackups(NaN) 不得清空全部备份,应回退保留 1 份', async () => {
    const dir = backupsDir()
    for (let i = 0; i < 3; i++) {
      const p = path.join(dir, `auto-${i}.zip`)
      await fsp.writeFile(p, `content-${i}`)
      const t = new Date(Date.now() - (10 - i) * 1000)
      await fsp.utimes(p, t, t)
    }
    await pruneBackups(Number.NaN)
    const list = await listAutoBackups()
    expect(list.length).toBe(1)
    expect(list[0].fileName).toBe('auto-2.zip')
  })

  it('pruneBackups 小数 keep 向下取整,不产生歧义切片', async () => {
    const dir = backupsDir()
    for (let i = 0; i < 3; i++) {
      const p = path.join(dir, `auto-${i}.zip`)
      await fsp.writeFile(p, `content-${i}`)
      const t = new Date(Date.now() - (10 - i) * 1000)
      await fsp.utimes(p, t, t)
    }
    const removed = await pruneBackups(1.9)
    expect(removed).toBe(2)
    const list = await listAutoBackups()
    expect(list.map((b) => b.fileName)).toEqual(['auto-2.zip'])
  })
})

describe('createBackup — 缺失文件处理', () => {
  it('可选文件(-wal/cron)缺失时被跳过,其余照常打包', async () => {
    await seedWorkspace()
    await fsp.rm(`${dbPath}-wal`, { force: true })
    await fsp.rm(path.join(userDataDir, 'cron-logs.jsonl'), { force: true })
    await fsp.rm(path.join(userDataDir, 'cron.user.json'), { force: true })

    const dest = path.join(tmpRoot, 'partial.zip')
    const result = await createBackup(dest)

    const { readZipFile } = await import('../../../src/main/utils/zip')
    const entries = await readZipFile(dest)
    const names = entries.map((e) => e.name)
    expect(names).toContain('settings.json')
    expect(names).toContain('workstation.db')
    expect(names).not.toContain('workstation.db-wal')
    expect(names).not.toContain('cron-logs.jsonl')
    expect(names).not.toContain('cron.user.json')
    // result.files 不含 manifest 自身
    expect(result.files).toBe(entries.length - 1)
  })

  it('空工作区(无任何可备份文件)应抛错而非生成空包', async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true })
    await fsp.mkdir(userDataDir, { recursive: true })
    await fsp.mkdir(eaaDataDir, { recursive: true })
    await expect(createBackup(path.join(tmpRoot, 'empty.zip'))).rejects.toThrow(
      'no backupable data found',
    )
  })

  it('backups/ 目录不存在时 listAutoBackups 返回空数组', async () => {
    // 上一用例已清空 tmpRoot,backups/ 必然不存在
    expect(await listAutoBackups()).toEqual([])
  })
})

describe('restoreFromZip — 坏包处理', () => {
  beforeAll(seedWorkspace)

  it('垃圾字节(非 zip)文件应拒绝', async () => {
    const garbage = path.join(tmpRoot, 'garbage.zip')
    await fsp.writeFile(garbage, Buffer.from('this is not a zip file'))
    await expect(restoreFromZip(garbage)).rejects.toThrow(/invalid zip/)
  })

  it('不存在的 zip 路径应拒绝', async () => {
    await expect(restoreFromZip(path.join(tmpRoot, 'missing.zip'))).rejects.toThrow(/ENOENT/)
  })

  it('eaa-data 条目含路径穿越(..)应整包拒绝', async () => {
    const evil = path.join(tmpRoot, 'zipslip.zip')
    const zipBuf = createZip([
      { name: 'manifest.json', data: makeManifest([]) },
      { name: 'eaa-data/../evil.txt', data: Buffer.from('x') },
    ])
    await fsp.writeFile(evil, zipBuf)
    await expect(restoreFromZip(evil)).rejects.toThrow(/unsafe zip entry name/)
  })
})

describe('runAutoBackupOnce', () => {
  beforeAll(async () => {
    await seedWorkspace()
    mocks.settingsGet.mockReturnValue({ backup: { keep: 2 } })
  })

  it('在 backups/ 生成 auto-*.zip,记录 lastAutoAt,并按 keep 修剪', async () => {
    const info = await runAutoBackupOnce()
    expect(info).not.toBeNull()
    expect(info?.fileName).toMatch(/^auto-.*\.zip$/)
    expect(info?.kind).toBe('auto')
    expect(mocks.settingsUpdate).toHaveBeenCalledWith('backup.lastAutoAt', expect.any(Number))
    const list = await listAutoBackups()
    expect(list.length).toBeLessThanOrEqual(2)
    expect(list.some((b) => b.fileName === info?.fileName)).toBe(true)
  })
})

afterAll(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true })
})
