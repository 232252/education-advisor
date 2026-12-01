// =============================================================
// 会话工作目录 IPC — 列产出文件 / 另存为
// 路径一律经 session-workspace 防穿越校验；另存走系统保存对话框。
// =============================================================

import { copyFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative } from 'node:path'
import * as IPC from '@shared/ipc-channels'
import { type BrowserWindow, dialog } from 'electron'
import {
  listSessionFiles,
  resolveSessionFile,
  sessionWorkspaceDir,
} from '../services/dsh/session-workspace'
import { resolveAppDataDir } from '../services/paths'
import { getDownloadService } from '../services/webui/downloads'
import {
  isOpaqueFileId,
  newFileId,
  registerSessionFile,
  resolveFileReference,
} from '../services/webui/file-plane'
import { handleIpc, isWebUiInvokeEvent } from './handle'

function webOwner(event: unknown): string {
  const clientId = (event as { clientId?: unknown } | null)?.clientId
  return typeof clientId === 'string' ? clientId : ''
}

export function registerWorkspaceHandlers(win: BrowserWindow): void {
  handleIpc(
    IPC.IPC_WORKSPACE_LIST,
    async (e, sessionId: unknown) => {
      if (typeof sessionId !== 'string' || !sessionId) {
        return { success: false, error: 'sessionId required', files: [] }
      }
      const files = await listSessionFiles(resolveAppDataDir(), sessionId)
      if (isWebUiInvokeEvent(e)) {
        const ownerClientId = webOwner(e)
        if (!ownerClientId) return { success: false, error: 'WebUI clientId required', files: [] }
        const root = sessionWorkspaceDir(resolveAppDataDir(), sessionId)
        if (!root) return { success: false, error: 'invalid sessionId', files: [] }
        const opaqueFiles = []
        for (const file of files) {
          const fileId = newFileId()
          await registerSessionFile({
            fileId,
            absolutePath: join(root, ...file.path.split('/')),
            rootDir: root,
            ownerClientId,
            name: file.path,
          })
          opaqueFiles.push({ fileId, path: file.path, size: file.size })
        }
        return { success: true, files: opaqueFiles }
      }
      return { success: true, files }
    },
    {
      onError: (msg) => ({ success: false, error: msg, files: [] }),
      label: (sessionId: unknown) => `workspace:list-files failed for "${String(sessionId)}"`,
    },
  )

  handleIpc(
    IPC.IPC_WORKSPACE_SAVE_AS,
    async (e, sessionId: unknown, relPath: unknown) => {
      if (typeof sessionId !== 'string' || typeof relPath !== 'string') {
        return { success: false, error: 'sessionId and relPath required' }
      }
      const appData = resolveAppDataDir()
      const source = await resolveSessionFile(appData, sessionId, relPath)
      let downloadSource = source
      const sessionRoot = sessionWorkspaceDir(appData, sessionId)
      if (isWebUiInvokeEvent(e)) {
        const ownerClientId = webOwner(e)
        if (!ownerClientId) return { success: false, error: 'WebUI clientId required' }
        if (isOpaqueFileId(relPath)) {
          const file = await resolveFileReference(relPath, { ownerClientId })
          if (file.kind !== 'session' || !sessionRoot) {
            return { success: false, error: '文件不存在或路径非法' }
          }
          const rel = relative(sessionRoot, file.path)
          if (
            rel === '..' ||
            rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) ||
            isAbsolute(rel)
          ) {
            return { success: false, error: '文件不存在或路径非法' }
          }
          downloadSource = file.path
        } else if (!source) {
          return { success: false, error: '文件不存在或路径非法' }
        }
        if (!downloadSource || !sessionRoot) {
          return { success: false, error: '文件不存在或路径非法' }
        }
        const download = await getDownloadService().createForFile({
          absolutePath: downloadSource,
          rootDir: sessionRoot,
          filename: basename(downloadSource),
          ownerClientId,
        })
        return { success: true, download }
      }
      if (!source) return { success: false, error: '文件不存在或路径非法' }
      if (!win || win.isDestroyed()) return { success: false, error: '窗口不可用' }
      const result = await dialog.showSaveDialog(win, {
        defaultPath: basename(source),
        title: '另存为',
      })
      if (result.canceled || !result.filePath) return { success: false, canceled: true }
      await copyFile(source, result.filePath)
      return { success: true, path: result.filePath }
    },
    {
      onError: (msg) => ({ success: false, error: msg }),
      label: () => 'workspace:save-as failed',
    },
  )
}
