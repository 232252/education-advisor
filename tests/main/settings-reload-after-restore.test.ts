// =============================================================
// batch 60 — restoreFromZip 后 settingsService 内存仍是旧值
// 恢复把 settings.json 写盘,但服务内存缓存不重载:
// ①自动备份 update('backup.lastAutoAt') 节流写盘用旧内存整体覆盖恢复值;
// ②恢复前挂起的节流写盘(旧内存)在恢复后落盘同样覆盖。
// 契约: reloadFromDisk() 丢弃挂起写盘+重读磁盘,后续 update 基于恢复值。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `settings-reload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return tmpDir
    throw new Error(`Unexpected path: ${name}`)
  }),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath },
}))

const { settingsService } = await import('../../src/main/services/settings-service')

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
})
afterAll(async () => {
  // 节流写盘的定时器挂在服务上:不落定就删目录,它会在文件跑完之后把目录建回来
  await settingsService.flush()
  try {
    await fsp.rm(tmpDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
})

describe('settingsService.reloadFromDisk — 恢复备份后一致性', () => {
  it('重载后 getSettings 反映磁盘恢复值', async () => {
    settingsService.update('general.theme', 'light')
    await settingsService.flush()
    // 模拟 restoreFromZip 把恢复的设置写盘(绕过服务内存)
    const restored = settingsService.getSettings()
    restored.general.theme = 'dark'
    await fsp.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify(restored, null, 2),
      'utf-8',
    )
    // 缺陷形态: 内存仍是 light
    settingsService.reloadFromDisk()
    expect(settingsService.getSettings().general.theme).toBe('dark')
  })

  it('重载丢弃挂起的旧写盘,后续 update 不覆盖恢复值', async () => {
    settingsService.update('general.theme', 'dark')
    await settingsService.flush()
    // 恢复前的挂起写盘(旧内存 light,300ms 节流未到)
    settingsService.update('general.theme', 'light')
    // 恢复写盘 dark
    const restored = settingsService.getSettings()
    restored.general.theme = 'dark'
    await fsp.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify(restored, null, 2),
      'utf-8',
    )
    settingsService.reloadFromDisk()
    // 模拟自动备份的无关更新 → 写盘必须基于恢复值
    settingsService.update('backup.keep', 5)
    await settingsService.flush()
    const onDisk = JSON.parse(
      await fsp.readFile(path.join(tmpDir, 'settings.json'), 'utf-8'),
    ) as { general: { theme: string }; backup: { keep: number } }
    expect(onDisk.general.theme).toBe('dark')
    expect(onDisk.backup.keep).toBe(5)
  })
})