// =============================================================
// 报告中心 RPC — list/read/download 三个通道
// 产物目录安全由 reports-service 边界校验保证
// =============================================================

import { copyFile } from 'node:fs/promises'
import { basename } from 'node:path'
import * as IPC from '@shared/ipc-channels'
import type {
  ReportDownloadResult,
  ReportListResult,
  ReportReadResult,
} from '@shared/types/reports'
import { type BrowserWindow, dialog } from 'electron'
import {
  getAgentOutputsDir,
  listReports,
  readReport,
  resolveReportPath,
} from '../services/reports-service'
import { getDownloadService } from '../services/webui/downloads'
import { handleIpc, isWebUiInvokeEvent } from './handle'

export function registerReportsHandlers(win?: BrowserWindow): void {
  handleIpc(
    IPC.IPC_REPORTS_LIST,
    (): ReportListResult => {
      return listReports()
    },
    (msg) => ({ success: false, entries: [], error: msg }),
  )

  handleIpc(IPC.IPC_REPORTS_READ, (_e, fileName: string): ReportReadResult => {
    return readReport(typeof fileName === 'string' ? fileName : '')
  })

  handleIpc(
    IPC.IPC_REPORTS_DOWNLOAD,
    async (e, fileName: unknown): Promise<ReportDownloadResult> => {
      if (
        typeof fileName !== 'string' ||
        !fileName ||
        fileName.includes('/') ||
        fileName.includes('\\') ||
        fileName.includes('\0')
      ) {
        return { success: false, error: '非法文件名' }
      }
      const source = resolveReportPath(fileName)
      if (isWebUiInvokeEvent(e)) {
        const clientId = (e as unknown as { clientId?: unknown }).clientId
        if (typeof clientId !== 'string' || !clientId) {
          return { success: false, error: 'WebUI clientId required' }
        }
        const download = await getDownloadService().createForFile({
          absolutePath: source,
          rootDir: getAgentOutputsDir(),
          filename: basename(source),
          ownerClientId: clientId,
        })
        return { success: true, download }
      }
      if (!win || win.isDestroyed()) return { success: false, error: '窗口不可用' }
      const result = await dialog.showSaveDialog(win, {
        defaultPath: basename(source),
        title: '另存为',
      })
      if (result.canceled || !result.filePath) return { success: false, canceled: true }
      await copyFile(source, result.filePath)
      return { success: true, path: result.filePath }
    },
    (msg) => ({ success: false, error: msg }),
  )
}
