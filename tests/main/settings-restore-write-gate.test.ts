// =============================================================
// batch 264 — 备份恢复替换文件期间,settings 的写盘要闸住
//
// 缺陷形态:restoreFromZip 的顺序是「安全备份(里面 flush 一次)→ 校验 → 关闭数据持有者 → 逐个替换
// 文件 → reloadFromDisk」。这中间 settings 的写盘没有被闸住,两处会把刚恢复的 settings.json 盖回旧内存:
//   ① 安全备份之后、替换之前起了一笔写盘(内容 = 恢复前的旧内存),它晚于替换落地 ——
//      reloadFromDisk 只是等它落完再读盘,读到的是旧值;
//   ② settings.json 替换之后、reloadFromDisk 之前(其余条目还在替换),这期间到点的节流写盘。
// cron 那一头 batch160 / 228 已经用「闸门 + 等在途落定」堵住同一个窗口,settings 没有。
//
// 契约:恢复含 settings.json 时 —— suspendWrites → flush(等在途落定)→ 替换 → reloadFromDisk →
// resumeWrites(finally 里,中途失败也重开)。闸门关着期间不再起写盘;重开之后照常,写的是恢复值。
// 真实的 settingsService;其余数据持有者 mock;atomicWrite 经一道可控的闸门(卡住在途写盘、
// 在替换窗口里插一笔更新、让某个条目替换失败)。
// =============================================================

import { app } from 'electron'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferred } from './helpers/deferred'

/** 写盘的可控闸门(一次性 / 可插钩子),见下面的 atomicWrite mock */
const writeControl = vi.hoisted(() => ({
  /** 卡住下一笔写 settings.json(「已开写、没落盘」),一次性 */
  hold: null as null | { entered: () => void; release: Promise<void> },
  /** 每次写盘之后顺带做的事(模拟替换窗口里发生的事) */
  onWrite: null as null | ((filePath: string) => Promise<void>),
  /** 写这个路径时报错(模拟替换中途失败) */
  failOn: null as string | null,
}))

/** 测试插进恢复流程的钩子:dbService.close() 在安全备份之后、替换文件之前被调到 */
const hooks = vi.hoisted(() => ({
  afterSafetyBackup: null as null | (() => Promise<void>),
}))

// 备份清单要 app.getVersion():electronMock() 的 app 只带 getPath / isPackaged,这里在它之上补一个。
// 其余路径都在它建的私有 userData 下,文件跑完由它落定写盘、删目录
vi.mock('electron', async () => {
  const { electronMock } = await import('./helpers/electron-mock')
  const mock = electronMock() as { app: Record<string, unknown> }
  return { ...mock, app: { ...mock.app, getVersion: () => '0.1.0-test' } }
})

vi.mock('../../src/main/utils/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/utils/atomic-write')>()
  return {
    ...actual,
    async atomicWrite(
      filePath: string,
      data: string | Buffer,
      encoding?: BufferEncoding,
    ): Promise<void> {
      const isSettings = path.basename(filePath) === 'settings.json'
      const hold = writeControl.hold
      if (hold && isSettings) {
        writeControl.hold = null
        hold.entered()
        await hold.release
      }
      if (filePath === writeControl.failOn) {
        writeControl.failOn = null
        throw new Error('EPERM: simulated replace failure')
      }
      await actual.atomicWrite(filePath, data, encoding)
      await writeControl.onWrite?.(filePath)
    },
  }
})

vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getSecret: vi.fn(() => '') },
}))
vi.mock('../../src/main/services/feishu-service', () => ({
  syncBitableNow: vi.fn(async () => ({ success: true })),
}))
vi.mock('../../src/main/services/eaa-bridge', async () => {
  const { app: electronApp } = await import('electron')
  return {
    eaaBridge: {
      getDataDir: () => path.join(electronApp.getPath('userData'), 'eaa-data'),
      shutdown: vi.fn(),
    },
  }
})
vi.mock('../../src/main/services/db-service', async () => {
  const { app: electronApp } = await import('electron')
  return {
    dbService: {
      getDbPath: () => path.join(electronApp.getPath('userData'), 'workstation.db'),
      close: vi.fn(async () => {
        await hooks.afterSafetyBackup?.()
      }),
      checkpointWal: vi.fn(() => true),
    },
  }
})
vi.mock('../../src/main/services/paths', async () => {
  const { app: electronApp } = await import('electron')
  const base = () => electronApp.getPath('userData')
  return {
    getAppPaths: () => ({
      academicsDir: path.join(base(), 'academics'),
      profilesDir: path.join(base(), 'profiles'),
      gradingDir: path.join(base(), 'grading'),
    }),
  }
})

import { settingsService } from '../../src/main/services/settings-service'

const { restoreFromZip } = await import('../../src/main/services/backup-service')
const { createZip } = await import('../../src/main/utils/zip')

const userData = app.getPath('userData')
const settingsFile = path.join(userData, 'settings.json')
const logsFile = path.join(userData, 'cron-logs.jsonl')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type OnDisk = { general: { theme: string }; backup: { keep: number } }
async function readDisk(): Promise<OnDisk> {
  return JSON.parse(await fsp.readFile(settingsFile, 'utf-8')) as OnDisk
}

/** 恢复包里的 settings.json:完整的一份设置,主题与保留份数换成与现在不同的值 */
function restoredSettings(): object {
  const full = JSON.parse(JSON.stringify(settingsService.getSettings())) as {
    general: Record<string, unknown>
    backup: Record<string, unknown>
  }
  full.general.theme = 'dark'
  full.backup.keep = 9
  return full
}

/** 恢复包:settings.json 在前,cron-logs.jsonl 在后(后者只是为了让 settings.json 替换完之后还有活要干) */
async function writeRestoreZip(fileName: string): Promise<string> {
  const settingsData = Buffer.from(JSON.stringify(restoredSettings()), 'utf-8')
  const logsData = Buffer.from('{"restored":true}\n', 'utf-8')
  const zipBuf = createZip([
    { name: 'settings.json', data: settingsData },
    { name: 'cron-logs.jsonl', data: logsData },
    {
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify({
          app: 'education-advisor',
          appVersion: '0.1.0-test',
          formatVersion: 1,
          createdAt: new Date().toISOString(),
          files: [
            { name: 'settings.json', size: settingsData.length },
            { name: 'cron-logs.jsonl', size: logsData.length },
          ],
        }),
        'utf-8',
      ),
    },
  ])
  const zipPath = path.join(userData, fileName)
  await fsp.writeFile(zipPath, zipBuf)
  return zipPath
}

beforeAll(async () => {
  await fsp.mkdir(path.join(userData, 'eaa-data', 'entities'), { recursive: true })
  await fsp.writeFile(
    path.join(userData, 'workstation.db'),
    Buffer.from([0x53, 0x51, 0x4c, 0x00, 0x01]),
  )
})

beforeEach(async () => {
  writeControl.hold = null
  writeControl.onWrite = null
  writeControl.failOn = null
  hooks.afterSafetyBackup = null
  // 起点:内存与磁盘都是「主题 light、保留 7 份」
  settingsService.reset()
  settingsService.update('general.theme', 'light')
  await settingsService.flush()
})

/** 用例卡住的在途写盘的放行函数:用例半路断了也要放行,否则写盘链(含收尾的 flush)一起卡死 */
let releaseHeld: (() => void) | null = null
afterEach(() => {
  releaseHeld?.()
  releaseHeld = null
  writeControl.hold = null
  writeControl.onWrite = null
  writeControl.failOn = null
  hooks.afterSafetyBackup = null
})

describe('settingsService — suspendWrites / resumeWrites', () => {
  it('闸门关着期间 update 不落盘;重开之后照常', async () => {
    settingsService.suspendWrites()
    settingsService.update('general.theme', 'dark')
    await settingsService.flush()
    expect((await readDisk()).general.theme).toBe('light')

    settingsService.resumeWrites()
    settingsService.update('general.theme', 'dark')
    await settingsService.flush()
    expect((await readDisk()).general.theme).toBe('dark')
  })

  it('可嵌套:两层挂起要恢复两次才重开', async () => {
    settingsService.suspendWrites()
    settingsService.suspendWrites()
    settingsService.resumeWrites()
    settingsService.update('general.theme', 'dark')
    await settingsService.flush()
    expect((await readDisk()).general.theme).toBe('light')

    settingsService.resumeWrites()
    settingsService.update('general.theme', 'dark')
    await settingsService.flush()
    expect((await readDisk()).general.theme).toBe('dark')
  })
})

describe('restoreFromZip — 恢复含 settings.json', () => {
  it('恢复完成后磁盘与内存都是恢复值', async () => {
    await restoreFromZip(await writeRestoreZip('restore-settings-plain.zip'))
    expect((await readDisk()).general.theme).toBe('dark')
    expect(settingsService.getSettings().general.theme).toBe('dark')
  })

  it('安全备份之后起的在途写盘先落定,再替换文件;最终是恢复值', async () => {
    const entered = deferred()
    const release = deferred()
    let writing: Promise<void> = Promise.resolve()
    hooks.afterSafetyBackup = async () => {
      // 安全备份里那一次 flush 已经过去:这时再起一笔写盘(旧内存)并把它卡在「已开写、没落盘」
      writeControl.hold = { entered: () => entered.resolve(), release: release.promise }
      settingsService.update('backup.keep', 2)
      writing = settingsService.flush()
      await entered.promise
    }

    const restoring = restoreFromZip(await writeRestoreZip('restore-settings-inflight.zip'))
    // 恢复若在「卡住在途写盘」之前就结束(比如失败),别干等 entered:把它先结束这件事带出来
    const earlyExit = restoring.then(
      () => new Error('恢复在卡住在途写盘之前就结束了'),
      (err: unknown) => err,
    )
    const first = await Promise.race([entered.promise.then(() => null), earlyExit])
    releaseHeld = () => release.resolve()
    if (first instanceof Error) throw first

    // 等到恢复自己走完为止(上限 1 秒):在途写盘卡着,恢复不该走到替换那一步
    let settled = false
    void restoring.then(() => {
      settled = true
    })
    const deadline = performance.now() + 1000
    while (!settled && performance.now() < deadline) {
      await sleep(20)
    }
    expect(settled, '在途写盘还没落盘,恢复就往下替换文件了').toBe(false)
    expect((await readDisk()).general.theme).toBe('light')

    release.resolve()
    releaseHeld = null
    await restoring
    await writing
    // 在途那笔(旧内存)先落地,随后才被恢复值替换;内存按盘重建
    expect((await readDisk()).general.theme).toBe('dark')
    expect(settingsService.getSettings().general.theme).toBe('dark')
  }, 10_000)

  it('替换窗口里到点的写盘不落地:旧内存不会盖掉刚恢复的值;闸门重开后写的是恢复值', async () => {
    // settings.json 已替换、后面的条目还在写 —— 这期间来一笔无关的更新,节流到点
    writeControl.onWrite = async (filePath) => {
      if (filePath !== logsFile) return
      writeControl.onWrite = null
      settingsService.update('backup.keep', 3)
      await settingsService.flush()
    }

    await restoreFromZip(await writeRestoreZip('restore-settings-window.zip'))

    expect((await readDisk()).general.theme).toBe('dark')
    expect(settingsService.getSettings().general.theme).toBe('dark')

    settingsService.update('backup.keep', 5)
    await settingsService.flush()
    const disk = await readDisk()
    expect(disk.general.theme).toBe('dark')
    expect(disk.backup.keep).toBe(5)
  })

  it('替换中途失败:闸门也要重开(之后的更新照常落盘)', async () => {
    writeControl.failOn = logsFile
    const zipPath = await writeRestoreZip('restore-settings-partial.zip')
    await expect(restoreFromZip(zipPath)).rejects.toThrow(/恢复中途失败/)

    settingsService.update('backup.keep', 4)
    await settingsService.flush()
    expect((await readDisk()).backup.keep).toBe(4)
  })
})
