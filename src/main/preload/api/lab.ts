// =============================================================
// Preload API — eaa-lab 实验室台账（桌面 / WebUI 共用）
// =============================================================

import type { LabAPI } from '@shared/api/lab'
import * as IPC from '@shared/ipc-channels'
import { ipcInvoke } from '@shared/ipc-runtime'

export const labApi: LabAPI = {
  init: (confirmed) => ipcInvoke(IPC.IPC_LAB_INIT, confirmed),
  get: (params) => ipcInvoke(IPC.IPC_LAB_GET, params),
  upsertItem: (params) => ipcInvoke(IPC.IPC_LAB_UPSERT_ITEM, params),
  itemDelete: (params) => ipcInvoke(IPC.IPC_LAB_ITEM_DELETE, params),
  checkExperiment: (experimentId) => ipcInvoke(IPC.IPC_LAB_CHECK_EXPERIMENT, experimentId),
  importPreview: (filePath) => ipcInvoke(IPC.IPC_LAB_IMPORT_PREVIEW, filePath),
  importApply: (params) => ipcInvoke(IPC.IPC_LAB_IMPORT_APPLY, params),
  changes: (params) => ipcInvoke(IPC.IPC_LAB_CHANGES, params),
  undo: (params) => ipcInvoke(IPC.IPC_LAB_UNDO, params),
  exportLedger: (params) => ipcInvoke(IPC.IPC_LAB_EXPORT, params),
}
