// =============================================================
// sys-handlers 信任边界回归
// - read-file 只接受受控上传根目录，或桌面对话框明确选择过的文件
// - WebUI 不能弹主机对话框、枚举打印机或触发宿主管理能力
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import * as IPC from '@shared/ipc-channels'
import { fileTmpDir } from './helpers/temp-dir'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const state = await vi.hoisted(async () => {
  if (typeof process.resourcesPath !== 'string' || !process.resourcesPath) {
    Object.defineProperty(process, 'resourcesPath', {
      value: process.env.TEMP || process.env.TMPDIR || '/tmp',
      configurable: true,
    })
  }
  const [{ fileTmpDir }, path] = await Promise.all([
    import('./helpers/temp-dir'),
    import('node:path'),
  ])
  return { userData: path.join(fileTmpDir(), 'sys-h3-test'), home: fileTmpDir() }
})

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return state.userData
    if (name === 'home') return state.home
    if (name === 'temp') return state.userData
    throw new Error(`Unexpected path: ${name}`)
  }),
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(),
  getPrintersAsync: vi.fn(async () => [
    { name: 'printer', description: '', displayName: 'Printer' },
  ]),
  relaunch: vi.fn(),
  exit: vi.fn(),
  checkForUpdates: vi.fn(),
  showUpdateDialog: vi.fn(),
  downloadUpdate: vi.fn(),
  installUpdate: vi.fn(),
  openInBrowser: vi.fn(async () => ({ success: true })),
  regenerateToken: vi.fn(async () => ({ success: true })),
  getStatusWhenReady: vi.fn(async () => ({ listening: true })),
}))

vi.mock('electron', () => ({
  app: {
    getPath: mocks.getPath,
    getVersion: vi.fn(() => 'test'),
    isPackaged: false,
    relaunch: mocks.relaunch,
    exit: mocks.exit,
  },
  BrowserWindow: class {},
  dialog: {
    showOpenDialog: mocks.showOpenDialog,
    showSaveDialog: mocks.showSaveDialog,
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }),
    on: vi.fn(),
  },
  Notification: class {
    static isSupported() { return false }
    show() {}
  },
  shell: { openExternal: vi.fn() },
}))

vi.mock('../../src/main/services/update-service', () => ({
  updateService: {
    checkForUpdates: mocks.checkForUpdates,
    showUpdateDialog: mocks.showUpdateDialog,
    setProgressListener: vi.fn(),
    downloadUpdate: mocks.downloadUpdate,
    installUpdate: mocks.installUpdate,
  },
}))

vi.mock('../../src/main/services/factory-reset', () => ({
  factoryResetAll: vi.fn(),
}))

vi.mock('../../src/main/ipc/settings-handlers', () => ({
  invalidateSettingsGetCache: vi.fn(),
}))

vi.mock('../../src/main/services/webui-service', () => ({
  webUiService: {
    getStatusWhenReady: mocks.getStatusWhenReady,
    openInBrowser: mocks.openInBrowser,
    regenerateToken: mocks.regenerateToken,
  },
}))

import { createWebInvokeEvent } from '../../src/main/ipc/handle'
import { registerSysHandlers } from '../../src/main/ipc/sys-handlers'
import { newFileId, registerUploadedFile } from '../../src/main/services/webui/file-plane'

const fakeWin = {
  isDestroyed: () => false,
  webContents: { getPrintersAsync: mocks.getPrintersAsync },
} as never

const webEvent = () => createWebInvokeEvent(() => {})
const loopbackWebAdminEvent = (surface: 'remote-web' | 'internal-host' = 'remote-web') =>
  createWebInvokeEvent(() => {}, { principal: 'web-admin', surface, loopback: true })
const ownedWebEvent = () =>
  createWebInvokeEvent(() => {}, { principal: 'teacher', clientId: 'client-a' })
const desktopEvent = {} as never

async function invoke(channel: string, event: unknown, ...args: unknown[]) {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`handler not registered: ${channel}`)
  return (await handler(event, ...args)) as Record<string, unknown>
}

function uploadsRoot(): string {
  return path.join(state.userData, 'webui-uploads')
}

describe('sys-handlers 信任边界', () => {
  const outsideFile = path.join(fileTmpDir(), 'outside-selected.txt')
  const uploadedFile = path.join(uploadsRoot(), 'uploaded.txt')
  const siblingFile = path.join(uploadsRoot() + '-evil', 'secret.txt')
  let linkFile = ''

  beforeAll(async () => {
    await fsp.mkdir(uploadsRoot(), { recursive: true })
    await fsp.mkdir(path.dirname(siblingFile), { recursive: true })
    await fsp.writeFile(outsideFile, 'selected outside content', 'utf-8')
    await fsp.writeFile(uploadedFile, 'uploaded content', 'utf-8')
    await fsp.writeFile(siblingFile, 'sibling secret', 'utf-8')

    // Windows 用 junction，避免文件符号链接需要额外特权；POSIX 用普通目录符号链接。
    const outsideDir = path.join(fileTmpDir(), 'symlink-target')
    const linkedDir = path.join(uploadsRoot(), 'linked-dir')
    await fsp.mkdir(outsideDir, { recursive: true })
    linkFile = path.join(linkedDir, 'secret.txt')
    await fsp.writeFile(path.join(outsideDir, 'secret.txt'), 'symlink secret', 'utf-8')
    await fsp.symlink(outsideDir, linkedDir, process.platform === 'win32' ? 'junction' : 'dir')

    registerSysHandlers(fakeWin)
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterAll(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['', 'non-empty string'],
    ['evil\0path.txt', 'null bytes'],
    ['../../../etc/passwd', 'path traversal'],
    ['..\\..\\windows\\system32', 'path traversal'],
    ['/tmp/foo/../bar/file.txt', 'path traversal'],
  ])('read-file 拒绝非法路径 %j', async (filePath, errorPart) => {
    const result = await invoke(IPC.IPC_SYS_READ_FILE, desktopEvent, filePath)
    expect(result).toMatchObject({ success: false, error: expect.stringContaining(errorPart) })
  })

  it('read-file 拒绝相对路径和允许根外的任意主机绝对路径', async () => {
    expect(await invoke(IPC.IPC_SYS_READ_FILE, desktopEvent, 'relative/file.txt')).toMatchObject({
      success: false,
      error: expect.stringContaining('absolute path'),
    })
    expect(await invoke(IPC.IPC_SYS_READ_FILE, desktopEvent, outsideFile)).toMatchObject({
      success: false,
      error: expect.stringContaining('Access denied'),
    })
    expect(await invoke(IPC.IPC_SYS_READ_FILE, desktopEvent, siblingFile)).toMatchObject({
      success: false,
      error: expect.stringContaining('Access denied'),
    })
  })

  it('read-file 拒绝通过符号链接逃逸的上传根目录', async () => {
    const result = await invoke(IPC.IPC_SYS_READ_FILE, webEvent(), linkFile)
    expect(result).toMatchObject({ success: false, error: expect.stringContaining('opaque fileId') })
  })

  it('read-file 允许桌面读取受控上传根目录；WebUI 绝对路径必须改为 opaque fileId', async () => {
    const desktop = await invoke(IPC.IPC_SYS_READ_FILE, desktopEvent, uploadedFile)
    expect(desktop).toMatchObject({
      success: true,
      content: 'uploaded content',
      path: await fsp.realpath(uploadedFile),
    })
    await expect(invoke(IPC.IPC_SYS_READ_FILE, webEvent(), uploadedFile)).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('opaque fileId'),
    })
  })

  it('read-file 接受 opaque fileId，校验归属且只回传 fileId', async () => {
    const fileId = newFileId()
    await registerUploadedFile({
      fileId,
      absolutePath: uploadedFile,
      ownerClientId: 'client-a',
      uploadsDir: uploadsRoot(),
    })
    await expect(invoke(IPC.IPC_SYS_READ_FILE, ownedWebEvent(), fileId)).resolves.toMatchObject({
      success: true,
      path: fileId,
      name: 'uploaded.txt',
      content: 'uploaded content',
    })
    await expect(
      invoke(
        IPC.IPC_SYS_READ_FILE,
        createWebInvokeEvent(() => {}, { principal: 'teacher', clientId: 'client-b' }),
        fileId,
      ),
    ).resolves.toMatchObject({ success: false, error: expect.stringContaining('access denied') })
  })

  it('桌面对话框选择后的文件句柄仅桌面可用，不提权给 WebUI', async () => {
    mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [outsideFile] })
    expect(await invoke(IPC.IPC_SYS_OPEN_DIALOG, desktopEvent, {})).toEqual({
      canceled: false,
      filePaths: [outsideFile],
    })
    expect(await invoke(IPC.IPC_SYS_READ_FILE, desktopEvent, outsideFile)).toMatchObject({
      success: true,
      content: 'selected outside content',
    })
    expect(await invoke(IPC.IPC_SYS_READ_FILE, webEvent(), outsideFile)).toMatchObject({
      success: false,
      error: expect.stringContaining('opaque fileId'),
    })
  })

  it('read-file 对不存在的允许根内文件返回失败信封', async () => {
    const result = await invoke(
      IPC.IPC_SYS_READ_FILE,
      desktopEvent,
      path.join(uploadsRoot(), 'missing.txt'),
    )
    expect(result).toEqual({ success: false, error: expect.any(String) })
  })

  it('open/save dialog：WebUI 明确拒绝，桌面照常调用', async () => {
    const openDenied = await invoke(IPC.IPC_SYS_OPEN_DIALOG, webEvent(), {})
    expect(openDenied).toMatchObject({
      success: false,
      canceled: true,
      code: 'WEBUI_NATIVE_CAPABILITY_DENIED',
      error: expect.stringContaining('WebUI'),
    })
    const saveDenied = await invoke(IPC.IPC_SYS_SAVE_DIALOG, webEvent(), {})
    expect(saveDenied).toMatchObject({
      success: false,
      canceled: true,
      code: 'WEBUI_NATIVE_CAPABILITY_DENIED',
    })
    expect(mocks.showOpenDialog).not.toHaveBeenCalled()
    expect(mocks.showSaveDialog).not.toHaveBeenCalled()

    mocks.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    mocks.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' })
    await invoke(IPC.IPC_SYS_OPEN_DIALOG, desktopEvent, {})
    await invoke(IPC.IPC_SYS_SAVE_DIALOG, desktopEvent, {})
    expect(mocks.showOpenDialog).toHaveBeenCalledTimes(1)
    expect(mocks.showSaveDialog).toHaveBeenCalledTimes(1)
  })

  it('save-dialog WebUI 分支只创建 opaque 受控下载 ticket', async () => {
    const result = await invoke(IPC.IPC_SYS_SAVE_DIALOG, ownedWebEvent(), {
      defaultPath: 'ranking.csv',
    })
    expect(result).toMatchObject({
      canceled: false,
      filePath: expect.stringMatching(/^download:[A-Za-z0-9_-]+$/),
      download: { filename: 'ranking.csv', mimeType: 'text/csv; charset=utf-8' },
    })
    expect(result.filePath).not.toContain(':\\')
    expect(mocks.showSaveDialog).not.toHaveBeenCalled()
  })

  it('printer enumeration：WebUI 明确拒绝，桌面允许', async () => {
    expect(await invoke(IPC.IPC_SYS_LIST_PRINTERS, webEvent())).toMatchObject({
      success: false,
      code: 'WEBUI_NATIVE_CAPABILITY_DENIED',
    })
    expect(mocks.getPrintersAsync).not.toHaveBeenCalled()
    expect(await invoke(IPC.IPC_SYS_LIST_PRINTERS, desktopEvent)).toEqual([
      { name: 'printer', description: '', displayName: 'Printer' },
    ])
    expect(mocks.getPrintersAsync).toHaveBeenCalledTimes(1)
  })

  it.each([
    IPC.IPC_SYS_GET_PATH,
    IPC.IPC_SYS_SHOW_UPDATE_DIALOG,
    IPC.IPC_SYS_CHECK_UPDATE,
    IPC.IPC_SYS_DOWNLOAD_UPDATE,
    IPC.IPC_SYS_INSTALL_UPDATE,
    IPC.IPC_SYS_RESTART_APP,
    IPC.IPC_SYS_FACTORY_RESET,
    IPC.IPC_SYS_WEBUI_OPEN,
    IPC.IPC_SYS_WEBUI_REGEN_TOKEN,
  ])('宿主管理/原生能力 %s 拒绝 WebUI', async (channel) => {
    const result = await invoke(channel, webEvent(), 'home')
    expect(result).toMatchObject({
      success: false,
      code: 'WEBUI_NATIVE_CAPABILITY_DENIED',
      error: expect.stringContaining('WebUI'),
    })
  })

  it.each([
    IPC.IPC_SYS_RESTART_APP,
    IPC.IPC_SYS_WEBUI_STATUS,
    IPC.IPC_SYS_WEBUI_OPEN,
    IPC.IPC_SYS_WEBUI_REGEN_TOKEN,
  ])('loopback web-admin 可执行 Host 管理动作 %s', async (channel) => {
    const result = await invoke(channel, loopbackWebAdminEvent(), { loopback: false })
    if (channel === IPC.IPC_SYS_WEBUI_STATUS) {
      expect(result).toMatchObject({ listening: true })
      expect(mocks.getStatusWhenReady).toHaveBeenCalledTimes(1)
      return
    }
    expect(result).toMatchObject({ success: true })
    if (channel === IPC.IPC_SYS_RESTART_APP) {
      expect(mocks.relaunch).toHaveBeenCalledTimes(1)
      expect(mocks.exit).toHaveBeenCalledWith(0)
    }
    if (channel === IPC.IPC_SYS_WEBUI_OPEN) {
      expect(mocks.openInBrowser).toHaveBeenCalledTimes(1)
    }
    if (channel === IPC.IPC_SYS_WEBUI_REGEN_TOKEN) {
      expect(mocks.regenerateToken).toHaveBeenCalledTimes(1)
    }
  })

  it.each([
    IPC.IPC_SYS_RESTART_APP,
    IPC.IPC_SYS_WEBUI_STATUS,
    IPC.IPC_SYS_WEBUI_OPEN,
    IPC.IPC_SYS_WEBUI_REGEN_TOKEN,
  ])('Host 管理动作 %s 拒绝非 loopback、缺失来源及 native-device 的 web-admin', async (channel) => {
    const remote = createWebInvokeEvent(() => {}, {
      principal: 'web-admin',
      surface: 'remote-web',
      loopback: false,
    })
    const missing = createWebInvokeEvent(() => {}, { principal: 'web-admin' })
    for (const event of [remote, missing, loopbackWebAdminEvent('internal-host')]) {
      expect(await invoke(channel, event, { loopback: true })).toMatchObject({
        success: false,
        code: 'WEBUI_NATIVE_CAPABILITY_DENIED',
      })
    }
    expect(mocks.relaunch).not.toHaveBeenCalled()
    expect(mocks.exit).not.toHaveBeenCalled()
    expect(mocks.getStatusWhenReady).not.toHaveBeenCalled()
    expect(mocks.openInBrowser).not.toHaveBeenCalled()
    expect(mocks.regenerateToken).not.toHaveBeenCalled()
  })

  it('restart 失败以失败信封返回给 Web 管理端，且内部 Host 重启行为不变', async () => {
    mocks.relaunch.mockImplementationOnce(() => {
      throw new Error('relaunch failed')
    })
    await expect(invoke(IPC.IPC_SYS_RESTART_APP, loopbackWebAdminEvent())).resolves.toEqual({
      success: false,
      error: 'relaunch failed',
    })
    expect(mocks.exit).not.toHaveBeenCalled()
    await expect(invoke(IPC.IPC_SYS_RESTART_APP, desktopEvent)).resolves.toEqual({ success: true })
    expect(mocks.relaunch).toHaveBeenCalledTimes(2)
    expect(mocks.exit).toHaveBeenCalledWith(0)
  })

  it('loopback web-admin 的 Host 动作白名单不放宽其他原生能力', async () => {
    for (const channel of [
      IPC.IPC_SYS_OPEN_DIALOG,
      IPC.IPC_SYS_GET_PATH,
      IPC.IPC_SYS_FACTORY_RESET,
      IPC.IPC_SYS_LIST_PRINTERS,
    ]) {
      expect(await invoke(channel, loopbackWebAdminEvent(), 'home')).toMatchObject({
        success: false,
        code: 'WEBUI_NATIVE_CAPABILITY_DENIED',
      })
    }
    expect(mocks.showOpenDialog).not.toHaveBeenCalled()
    expect(mocks.getPrintersAsync).not.toHaveBeenCalled()
  })
})
