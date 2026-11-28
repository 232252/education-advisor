// =============================================================
// batch 66 — 托盘"显示窗口"不还原最小化窗口
// showWindow 只判 isVisible: Windows 上最小化窗口 visible=true →
// 仅 focus() 不 restore(),托盘双击/菜单"显示窗口"无效。
// 契约: 最小化时先 restore 再 focus。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpRoot = path.join(fileTmpDir(), `tray-restore-${Date.now()}`)
const resourcesDir = path.join(tmpRoot, 'resources')

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(() => ({ general: { minimizeToTray: true } })),
  trayOn: vi.fn(),
  menuTemplate: null as null | Array<{ label?: string; click?: () => void }>,
}))

vi.mock('electron', () => ({
  app: { quit: vi.fn(), getPath: vi.fn(() => tmpRoot) },
  Menu: {
    buildFromTemplate: vi.fn((tpl: Array<{ label?: string; click?: () => void }>) => {
      mocks.menuTemplate = tpl
      return {}
    }),
  },
  Tray: vi.fn(function () {
    return {
      setToolTip: vi.fn(),
      setContextMenu: vi.fn(),
      on: mocks.trayOn,
      destroy: vi.fn(),
    }
  }),
  nativeImage: {
    createFromPath: vi.fn(() => ({ resize: vi.fn(() => ({})) })),
    createEmpty: vi.fn(() => ({ addRepresentation: vi.fn() })),
  },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: mocks.getSettings },
}))
vi.mock('../../src/main/services/webui-service', () => ({
  webUiService: {
    getStatus: () => ({ listening: false, protocol: 'https' }),
    openInBrowser: vi.fn(),
  },
}))

import { initTray } from '../../src/main/services/tray-service'

beforeAll(async () => {
  Object.defineProperty(process, 'resourcesPath', { value: resourcesDir, configurable: true })
  await fsp.mkdir(resourcesDir, { recursive: true })
  await fsp.writeFile(path.join(resourcesDir, 'icon.ico'), 'fake')
})
afterAll(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
})

describe('showWindow — 最小化还原', () => {
  it('最小化窗口: 托盘双击先 restore 再 focus(不只 focus)', () => {
    const win = {
      isVisible: vi.fn(() => true), // Windows 最小化时 visible 仍 true
      isMinimized: vi.fn(() => true),
      restore: vi.fn(),
      focus: vi.fn(),
      show: vi.fn(),
    }
    initTray(win as never)
    // 捕获 double-click 回调并触发
    const dbl = mocks.trayOn.mock.calls.find((c) => c[0] === 'double-click')
    expect(dbl).toBeTruthy()
    ;(dbl?.[1] as () => void)()
    expect(win.restore).toHaveBeenCalledTimes(1)
    expect(win.focus).toHaveBeenCalled()
  })

  it('菜单"显示窗口"同样还原最小化', () => {
    const win = {
      isVisible: vi.fn(() => true),
      isMinimized: vi.fn(() => true),
      restore: vi.fn(),
      focus: vi.fn(),
      show: vi.fn(),
    }
    initTray(win as never)
    const item = mocks.menuTemplate?.find((m) => m.label === '显示窗口')
    expect(item?.click).toBeTruthy()
    item?.click?.()
    expect(win.restore).toHaveBeenCalled()
  })

  it('正常可见窗口只 focus 不 restore(不回归)', () => {
    const win = {
      isVisible: vi.fn(() => true),
      isMinimized: vi.fn(() => false),
      restore: vi.fn(),
      focus: vi.fn(),
      show: vi.fn(),
    }
    initTray(win as never)
    const dbl = mocks.trayOn.mock.calls.find((c) => c[0] === 'double-click')
    ;(dbl?.[1] as () => void)()
    expect(win.restore).not.toHaveBeenCalled()
    expect(win.focus).toHaveBeenCalled()
  })
})