// =============================================================
// Preload API — dsh-im 连接中心
// =============================================================

import type { DshImBootProgress, EducationPluginInstall } from '@shared/api/dsh-im'
import * as IPC from '@shared/ipc-channels'
import { ipcInvoke } from '@shared/ipc-runtime'
import { subscribe } from './subscribe'

export const dshImApi = {
  open: () => ipcInvoke(IPC.IPC_DSH_IM_OPEN),
  status: () => ipcInvoke(IPC.IPC_DSH_IM_STATUS),
  stop: () => ipcInvoke(IPC.IPC_DSH_IM_STOP),
  show: (bounds: { x: number; y: number; width: number; height: number }) =>
    ipcInvoke(IPC.IPC_DSH_IM_SHOW, bounds),
  hide: () => ipcInvoke(IPC.IPC_DSH_IM_HIDE),
  onClosed: (callback: () => void) => subscribe(IPC.IPC_DSH_IM_CLOSED, callback),
  pluginInstall: () => ipcInvoke(IPC.IPC_DSH_IM_PLUGIN_INSTALL),
  onProgress: (callback: (progress: DshImBootProgress) => void) =>
    subscribe(IPC.IPC_DSH_IM_PROGRESS, callback),
  onInstall: (callback: (install: EducationPluginInstall) => void) =>
    subscribe(IPC.IPC_DSH_IM_INSTALL, callback),
}
