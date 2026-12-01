// =============================================================
// IPC API 类型 — 数据备份/恢复域 (window.api.backup)
// =============================================================

import type { WebDownloadInfo } from './sys'

export interface AutoBackupInfo {
  /** 备份文件名(位于 {userData}/backups/ 下) */
  fileName: string
  sizeBytes: number
  /** 创建时间(epoch ms,文件 mtime) */
  createdAt: number
  kind: 'auto' | 'pre-restore'
}

export interface BackupAPI {
  /** 弹保存对话框 → 打包核心数据为 zip */
  createDialog: () => Promise<{
    success: boolean
    /** 用户取消对话框 */
    canceled?: boolean
    path?: string
    files?: number
    bytes?: number
    /** WebUI 一次性受控下载；桌面分支无此字段 */
    download?: WebDownloadInfo
    error?: string
  }>
  /** 桌面弹选择对话框；WebUI 传入 pickFile 返回的 opaque fileId */
  restoreDialog: (fileId?: string) => Promise<{
    success: boolean
    canceled?: boolean
    /** 成功恢复后必须重启应用 */
    requiresRestart?: boolean
    restoredFiles?: number
    safetyBackupPath?: string
    error?: string
  }>
  /** 列出自动/安全备份 */
  listAuto: () => Promise<{ success: boolean; data?: AutoBackupInfo[]; error?: string }>
  /** 删除一个备份文件 */
  deleteAuto: (fileName: string) => Promise<{ success: boolean; error?: string }>
}
