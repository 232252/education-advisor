import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcMocks } from './helpers/electron-ipc'

vi.mock('electron', async () => (await import('./helpers/electron-ipc')).mockIpcRendererModule())

import { createWindowApi } from '../../src/main/preload/api/create-window-api'
import { labApi } from '../../src/main/preload/api/lab'
import { canAccessChannel } from '../../src/main/ipc/access-policy'
import * as IPC from '../../src/shared/ipc-channels'

const plan = {
  planId: 'plan-1',
  baseRevision: 0,
  operations: [],
  data: {
    schemaVersion: 1,
    revision: 0,
    buildings: [],
    floors: [],
    rooms: [],
    units: [],
    experiments: [],
    sources: [],
    standardRefs: [],
    changes: [],
  },
}

describe('eaa-lab IPC contract', () => {
  beforeEach(() => {
    ipcMocks.invoke.mockReset()
    ipcMocks.invoke.mockResolvedValue({ success: true })
  })

  it('共享通道名与 typed preload 方法一一对应', () => {
    expect(IPC.IPC_LAB_GET).toBe('lab:get')
    expect(IPC.IPC_LAB_INIT).toBe('lab:init')
    expect(IPC.IPC_LAB_UPSERT_ITEM).toBe('lab:upsert-item')
    expect(IPC.IPC_LAB_ITEM_DELETE).toBe('lab:item-delete')
    expect(IPC.IPC_LAB_CHECK_EXPERIMENT).toBe('lab:check-experiment')
    expect(IPC.IPC_LAB_IMPORT_PREVIEW).toBe('lab:import-preview')
    expect(IPC.IPC_LAB_IMPORT_APPLY).toBe('lab:import-apply')
    expect(IPC.IPC_LAB_CHANGES).toBe('lab:changes')
    expect(IPC.IPC_LAB_UNDO).toBe('lab:undo')
    expect(IPC.IPC_LAB_EXPORT).toBe('lab:export')

    void labApi.init(true)
    expect(ipcMocks.invoke).toHaveBeenLastCalledWith(IPC.IPC_LAB_INIT, true)
    void labApi.get({ forceRefresh: true })
    expect(ipcMocks.invoke).toHaveBeenLastCalledWith(IPC.IPC_LAB_GET, { forceRefresh: true })
    const item = {
      id: 'i1',
      name: '试管',
      spec: '',
      quantity: 1,
      unit: '个',
      status: 'ok',
      note: '',
      standardRefs: [],
    }
    const upsert = { unitId: 'u1', item, confirmed: true as const }
    void labApi.upsertItem(upsert)
    expect(ipcMocks.invoke).toHaveBeenLastCalledWith(IPC.IPC_LAB_UPSERT_ITEM, upsert)
    const deletion = { unitId: 'u1', itemId: 'i1', confirmed: true as const }
    void labApi.itemDelete(deletion)
    expect(ipcMocks.invoke).toHaveBeenLastCalledWith(IPC.IPC_LAB_ITEM_DELETE, deletion)
    void labApi.checkExperiment('exp-1')
    expect(ipcMocks.invoke).toHaveBeenLastCalledWith(IPC.IPC_LAB_CHECK_EXPERIMENT, 'exp-1')
    void labApi.importPreview('C:\\eaa-data\\lab-imports\\x.json')
    expect(ipcMocks.invoke).toHaveBeenLastCalledWith(
      IPC.IPC_LAB_IMPORT_PREVIEW,
      'C:\\eaa-data\\lab-imports\\x.json',
    )
    const apply = { plan, confirmed: true as const }
    void labApi.importApply(apply)
    expect(ipcMocks.invoke).toHaveBeenLastCalledWith(IPC.IPC_LAB_IMPORT_APPLY, apply)

    void labApi.changes({ limit: 20 })
    expect(ipcMocks.invoke).toHaveBeenLastCalledWith(IPC.IPC_LAB_CHANGES, { limit: 20 })
    const undo = { changeId: 'chg_1', confirmed: true as const }
    void labApi.undo(undo)
    expect(ipcMocks.invoke).toHaveBeenLastCalledWith(IPC.IPC_LAB_UNDO, undo)
    const exported = { targetPath: 'C:\\out\\lab.json', confirmed: true as const }
    void labApi.exportLedger(exported)
    expect(ipcMocks.invoke).toHaveBeenLastCalledWith(IPC.IPC_LAB_EXPORT, exported)
  })

  it('createWindowApi 聚合 api.lab，桌面与 WebUI 共用', () => {
    expect(createWindowApi().lab).toBe(labApi)
  })

  it('teacher 可业务读写，readonly 只能读取与核对', () => {
    for (const channel of [
      IPC.IPC_LAB_GET,
      IPC.IPC_LAB_CHECK_EXPERIMENT,
      IPC.IPC_LAB_CHANGES,
    ]) {
      expect(canAccessChannel('teacher', channel).allowed).toBe(true)
      expect(canAccessChannel('readonly', channel).allowed).toBe(true)
    }
    for (const channel of [
      IPC.IPC_LAB_INIT,
      IPC.IPC_LAB_UPSERT_ITEM,
      IPC.IPC_LAB_ITEM_DELETE,
      IPC.IPC_LAB_IMPORT_PREVIEW,
      IPC.IPC_LAB_IMPORT_APPLY,
      IPC.IPC_LAB_UNDO,
      IPC.IPC_LAB_EXPORT,
    ]) {
      expect(canAccessChannel('teacher', channel).allowed).toBe(true)
      expect(canAccessChannel('readonly', channel).allowed).toBe(false)
    }
  })
})
