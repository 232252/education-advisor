// =============================================================
// batch 216 — 测试里统一替换 electron 的 app.getPath(tests/main/helpers/electron-mock.ts)
//
// 缺陷形态:36 个测试文件把 userData 指到系统临时目录的根(getPath: () => os.tmpdir()),
// 被测代码写出的 settings.json / logs / profiles 落在公共位置、没人清理。
// 逐个文件各写一套「建目录 + 清理」又容易漏,所以收成一个助手。
//
// 契约:
//   - getPath('userData') 是一个已存在的目录,且不是系统临时目录本身;其它路径在它下面;
//   - extra 里的成员原样合进来;
//   - 在真实的 vi.mock 工厂里用(async + 动态 import):从 'electron' 取到的 app 就是它。
//
// 注意:助手必须在「收集阶段」被加载(文件顶部的静态 import,或工厂在 import 源码模块时被触发),
// 它登记的 afterAll 才算数;等到某个用例里才第一次碰它,钩子登记得太晚,目录就不会被删。
// 目录删没删由 npm test 的私有临时目录预算把关(本文件单独跑应为 0 个残留),不在这里的
// afterAll 里断言 —— afterAll 后注册的先执行,排在助手自己的清理之前。
// =============================================================

import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join, relative } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { electronMock } from './helpers/electron-mock'

const mocked = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', async () => {
  // 工厂里仍然动态 import:工厂可能早于本文件的静态 import 被执行(源码模块先 import 了 electron)
  const { electronMock: make } = await import('./helpers/electron-mock')
  const module = make({ extra: { ipcMain: { handle: vi.fn() } } }) as { app: { getPath: (name: string) => string } }
  mocked.userData = module.app.getPath('userData')
  return module
})

describe('electronMock', () => {
  it('puts every path under one private userData that already exists', () => {
    const module = electronMock() as { app: { getPath: (name: string) => string; isPackaged: boolean } }
    const userData = module.app.getPath('userData')
    expect(existsSync(userData)).toBe(true)
    expect(dirname(userData)).toBe(os.tmpdir())
    expect(relative(os.tmpdir(), userData).startsWith('ea-userdata-')).toBe(true)
    expect(module.app.getPath('logs')).toBe(join(userData, 'logs'))
    expect(module.app.isPackaged).toBe(false)
  })

  it('merges extra members so a test can add ipcMain / dialog and keep the same paths', () => {
    const handle = vi.fn()
    const module = electronMock({ extra: { ipcMain: { handle } } }) as { ipcMain: { handle: typeof handle } }
    expect(module.ipcMain.handle).toBe(handle)
  })

  it('works inside a real vi.mock factory — the app the code under test sees is this one', async () => {
    const { app } = await import('electron')
    expect(app.getPath('userData')).toBe(mocked.userData)
    expect(mocked.userData).not.toBe(os.tmpdir())
    expect(existsSync(mocked.userData)).toBe(true)
  })

  it('settleSettingsService waits for the real settingsService to finish writing (batch220)', async () => {
    // 真实 settingsService 在 constructor 里就起了一次写盘、update 又是 500ms 节流:机器忙时这些写盘会越过
    // 测试文件的收尾,把刚删掉的 userData 建回来。electronMock() 登记的 afterAll 靠它等写盘落定。
    const { settingsService } = await import('../../src/main/services/settings-service')
    const { settleSettingsService } = await import('./helpers/electron-mock')
    const themeOnDisk = (): string | null => {
      try {
        return (JSON.parse(readFileSync(join(mocked.userData, 'settings.json'), 'utf8')) as { general: { theme: string } }).general.theme
      } catch {
        return null
      }
    }
    settingsService.update('general.theme', 'dark')
    expect(themeOnDisk()).not.toBe('dark') // 节流的定时器还挂着
    await settleSettingsService()
    expect(themeOnDisk()).toBe('dark')
  })
})
