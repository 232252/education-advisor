// =============================================================
// 数据备份/恢复 IPC 处理器
// - backup:create-dialog: 弹保存对话框 → 打包核心数据为 zip
// - backup:restore-dialog: 弹选择对话框 → 校验 → 安全备份 → 恢复(danger)
// - backup:list-auto / delete-auto: 管理 {userData}/backups/
// 返回约定: { success, canceled?, error?, ...data }
// (失败信封/日志骨架统一走 handleIpc,标签与通道名一致)
// =============================================================

import * as IPC from '@shared/ipc-channels'
import { type BrowserWindow, dialog } from 'electron'
import {
  createBackup,
  deleteAutoBackup,
  listAutoBackups,
  restoreFromZip,
} from '../services/backup-service'
import { getDownloadService } from '../services/webui/downloads'
import { resolveUploadedFile } from '../services/webui/file-plane'
import { formatTimestampFileSafe } from '../utils/format-timestamp'
import { getWebUploadsDir, handleIpc, isWebUiInvokeEvent } from './handle'

function backupStamp(): string {
  return formatTimestampFileSafe()
}

function webOwner(event: unknown): string {
  const clientId = (event as { clientId?: unknown } | null)?.clientId
  return typeof clientId === 'string' ? clientId : ''
}

export function registerBackupHandlers(win: BrowserWindow): void {
  handleIpc(IPC.IPC_BACKUP_CREATE_DIALOG, async (e) => {
    const filename = `education-advisor-backup-${backupStamp()}.zip`
    if (isWebUiInvokeEvent(e)) {
      const ownerClientId = webOwner(e)
      if (!ownerClientId) return { success: false, error: 'WebUI clientId required' }
      const downloads = getDownloadService()
      const created = await downloads.create({ filename, ownerClientId })
      try {
        const { files, bytes } = await createBackup(
          downloads.resolveDestination(created.reference, ownerClientId),
        )
        const download = await downloads.finalize(created.reference, ownerClientId)
        return { success: true, files, bytes, download }
      } catch (err) {
        downloads.cancel(created.reference, ownerClientId)
        throw err
      }
    }
    const result = await dialog.showSaveDialog(win, {
      title: '备份数据到…',
      defaultPath: filename,
      filters: [{ name: '备份文件', extensions: ['zip'] }],
    })
    if (result.canceled || !result.filePath) {
      return { success: false, canceled: true }
    }
    const { files, bytes } = await createBackup(result.filePath)
    return { success: true, path: result.filePath, files, bytes }
  })

  handleIpc(IPC.IPC_BACKUP_RESTORE_DIALOG, async (e, fileId?: string) => {
    if (isWebUiInvokeEvent(e)) {
      const ownerClientId = webOwner(e)
      if (!ownerClientId) return { success: false, error: 'WebUI clientId required' }
      if (typeof fileId !== 'string' || !fileId) {
        return { success: false, error: 'fileId required' }
      }
      const uploaded = await resolveUploadedFile(fileId, {
        ownerClientId,
        uploadsDir: getWebUploadsDir(e),
      })
      const restore = await restoreFromZip(uploaded.path)
      // safetyBackupPath 是主机路径，只保留桌面返回。
      return {
        success: true,
        requiresRestart: true,
        restoredFiles: restore.restoredFiles,
      }
    }
    const result = await dialog.showOpenDialog(win, {
      title: '选择要恢复的备份文件',
      filters: [{ name: '备份文件', extensions: ['zip'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, canceled: true }
    }
    const restore = await restoreFromZip(result.filePaths[0])
    return { success: true, requiresRestart: true, ...restore }
  })

  handleIpc(IPC.IPC_BACKUP_LIST_AUTO, async () => {
    const data = await listAutoBackups()
    return { success: true, data }
  })

  handleIpc(IPC.IPC_BACKUP_DELETE_AUTO, async (_e, fileName: string) => {
    await deleteAutoBackup(String(fileName))
    return { success: true }
  })

  console.log('[IPC] Backup handlers registered')
}
