import * as IPC from '@shared/ipc-channels'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (e: unknown, ...args: unknown[]) => Promise<unknown>>()
const mocks = vi.hoisted(() => ({
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(),
  createBackup: vi.fn(async () => ({ files: 1, bytes: 2 })),
  restoreFromZip: vi.fn(async () => ({ restored: true })),
  listAutoBackups: vi.fn(async () => []),
  deleteAutoBackup: vi.fn(async () => {}),
  resolveUploadedFile: vi.fn(async () => ({ path: 'C:/uploads/backup.zip', name: 'backup.zip', size: 10 })),
  createDownload: vi.fn(async () => ({
    reference: 'download:ticket-1',
    download: { ticket: 'ticket-1', url: '/download?ticket=ticket-1', filename: 'backup.zip', mimeType: 'application/zip', expiresAt: 1 },
  })),
  resolveDestination: vi.fn(() => 'C:/downloads/pending-1'),
  finalizeDownload: vi.fn(async () => ({ ticket: 'ticket-1', url: '/download?ticket=ticket-1', filename: 'backup.zip', mimeType: 'application/zip', expiresAt: 1 })),
  cancelDownload: vi.fn(),
}))

vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: mocks.showOpenDialog,
    showSaveDialog: mocks.showSaveDialog,
  },
  ipcMain: {
    handle: vi.fn((channel: string, fn: (e: unknown, ...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, fn)
    }),
    on: vi.fn(),
  },
}))

vi.mock('../../src/main/services/backup-service', () => ({
  createBackup: mocks.createBackup,
  restoreFromZip: mocks.restoreFromZip,
  listAutoBackups: mocks.listAutoBackups,
  deleteAutoBackup: mocks.deleteAutoBackup,
}))

vi.mock('../../src/main/services/webui/downloads', () => ({
  getDownloadService: () => ({
    create: mocks.createDownload,
    resolveDestination: mocks.resolveDestination,
    finalize: mocks.finalizeDownload,
    cancel: mocks.cancelDownload,
  }),
}))

vi.mock('../../src/main/services/webui/file-plane', () => ({
  resolveUploadedFile: mocks.resolveUploadedFile,
}))

vi.mock('../../src/main/services/paths', () => ({
  resolveAppDataDir: () => 'C:/app-data',
}))

import { createWebInvokeEvent } from '../../src/main/ipc/handle'
import { registerBackupHandlers } from '../../src/main/ipc/backup-handlers'

const fakeWin = { isDestroyed: () => false } as never
const webEvent = () => createWebInvokeEvent(() => {}, { principal: 'teacher', clientId: 'client-a' })

async function invoke(channel: string, event: unknown, ...args: unknown[]) {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`handler not registered: ${channel}`)
  return fn(event, ...args)
}

describe('backup-handlers WebUI 下载/上传流程', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
    registerBackupHandlers(fakeWin)
  })

  it('WebUI 创建备份走 Host 任务 + 受控下载，不弹主机对话框', async () => {
    await expect(invoke(IPC.IPC_BACKUP_CREATE_DIALOG, webEvent())).resolves.toMatchObject({
      success: true,
      files: 1,
      bytes: 2,
      download: { ticket: 'ticket-1', url: '/download?ticket=ticket-1' },
    })
    expect(mocks.showSaveDialog).not.toHaveBeenCalled()
    expect(mocks.createBackup).toHaveBeenCalledWith('C:/downloads/pending-1')
    expect(mocks.finalizeDownload).toHaveBeenCalledWith('download:ticket-1', 'client-a')
  })

  it('WebUI 恢复只接受 opaque fileId，且不返回主机安全备份路径', async () => {
    const result = await invoke(IPC.IPC_BACKUP_RESTORE_DIALOG, webEvent(), 'f_opaque')
    expect(result).toMatchObject({ success: true, requiresRestart: true })
    expect(result).not.toHaveProperty('safetyBackupPath')
    expect(mocks.resolveUploadedFile).toHaveBeenCalledWith('f_opaque', {
      ownerClientId: 'client-a',
      uploadsDir: expect.stringContaining('webui-uploads'),
    })
    expect(mocks.restoreFromZip).toHaveBeenCalledWith('C:/uploads/backup.zip')
    expect(mocks.showOpenDialog).not.toHaveBeenCalled()
  })

  it('loopback web-admin 恢复备份后返回 requiresRestart，可衔接 Host 重启', async () => {
    const event = createWebInvokeEvent(() => {}, {
      principal: 'web-admin',
      surface: 'remote-web',
      loopback: true,
      clientId: 'owner-a',
    })
    await expect(invoke(IPC.IPC_BACKUP_RESTORE_DIALOG, event, 'f_opaque')).resolves.toEqual({
      success: true,
      requiresRestart: true,
      restoredFiles: undefined,
    })
    expect(mocks.showOpenDialog).not.toHaveBeenCalled()
  })

  it('WebUI 未选备份文件时明确失败，不弹主机对话框', async () => {
    await expect(invoke(IPC.IPC_BACKUP_RESTORE_DIALOG, webEvent())).resolves.toMatchObject({
      success: false,
      error: 'fileId required',
    })
    expect(mocks.showOpenDialog).not.toHaveBeenCalled()
  })

  it('WebUI 可删除自动备份，桌面创建/恢复对话框照常工作', async () => {
    await expect(invoke(IPC.IPC_BACKUP_DELETE_AUTO, webEvent(), 'old.zip')).resolves.toEqual({
      success: true,
    })
    mocks.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: 'C:/backup.zip' })
    mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['C:/restore.zip'] })

    await expect(invoke(IPC.IPC_BACKUP_CREATE_DIALOG, {})).resolves.toMatchObject({
      success: true,
      path: 'C:/backup.zip',
    })
    await expect(invoke(IPC.IPC_BACKUP_RESTORE_DIALOG, {})).resolves.toMatchObject({
      success: true,
      requiresRestart: true,
    })
    expect(mocks.showSaveDialog).toHaveBeenCalledTimes(1)
    expect(mocks.showOpenDialog).toHaveBeenCalledTimes(1)
    expect(mocks.createBackup).toHaveBeenCalledWith('C:/backup.zip')
    expect(mocks.restoreFromZip).toHaveBeenCalledWith('C:/restore.zip')
    expect(mocks.deleteAutoBackup).toHaveBeenCalledWith('old.zip')
  })
})
