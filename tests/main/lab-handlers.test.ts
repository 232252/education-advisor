import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabImportPlan } from '../../src/shared/api/lab'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  getDataDir: vi.fn(() => 'C:\\eaa-data'),
  resolveUploadedFile: vi.fn(async () => ({ path: 'C:\\app-data\\webui-uploads\\lab.json', name: 'lab.json', size: 100 })),
  fsp: {
    realpath: vi.fn(async (value: string) => value),
    stat: vi.fn(async () => ({ isFile: () => true, size: 100 })),
    mkdir: vi.fn(async () => {}),
    copyFile: vi.fn(async () => {}),
    rm: vi.fn(async () => {}),
  },
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, handler)
    }),
    on: vi.fn(),
  },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.execute, getDataDir: mocks.getDataDir },
  getErrorMessage: (result: { data?: unknown; stderr?: string }, fallback: string) =>
    typeof result.data === 'string' && result.data ? result.data : result.stderr || fallback,
}))
vi.mock('../../src/main/services/paths', () => ({ resolveAppDataDir: () => 'C:\\app-data' }))
vi.mock('../../src/main/services/webui/file-plane', () => ({
  isOpaqueFileId: (value: unknown) => typeof value === 'string' && value.startsWith('f_'),
  resolveUploadedFile: mocks.resolveUploadedFile,
}))
vi.mock('node:fs/promises', () => ({ default: mocks.fsp }))

import * as IPC from '../../src/shared/ipc-channels'
import { registerLabHandlers } from '../../src/main/ipc/lab-handlers'

async function callEvent<T = Record<string, unknown>>(
  channel: string,
  event: unknown,
  ...args: unknown[]
): Promise<T> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`missing handler ${channel}`)
  return (await handler(event, ...args)) as T
}

async function call<T = Record<string, unknown>>(channel: string, ...args: unknown[]): Promise<T> {
  return callEvent<T>(channel, {}, ...args)
}

const item = {
  id: 'item-1',
  name: '烧杯',
  spec: '250mL',
  quantity: 12,
  unit: '个',
  status: 'ok',
  note: '',
  standardRefs: [],
}

const plan: LabImportPlan = {
  planId: 'plan_1',
  baseRevision: 3,
  operations: [{ op: 'upsert', entity: 'unit', id: 'unit-1' }],
  data: {
    schemaVersion: 1,
    revision: 3,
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

describe('lab-handlers IPC boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.execute.mockResolvedValue({ success: true, data: { revision: 4 }, stderr: '', exitCode: 0 })
    mocks.getDataDir.mockReturnValue('C:\\eaa-data')
    registerLabHandlers()
  })

  it('init 必须显式确认，并构造 lab init', async () => {
    expect(await call(IPC.IPC_LAB_INIT, false)).toMatchObject({ success: false })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(await call(IPC.IPC_LAB_INIT, true)).toMatchObject({ success: true })
    expect(mocks.execute).toHaveBeenLastCalledWith({
      command: 'lab',
      args: ['init'],
      timeout: 30_000,
      forceRefresh: false,
    })
  })

  it('get 构造读取命令并支持强制刷新', async () => {
    expect(await call(IPC.IPC_LAB_GET)).toMatchObject({ success: true, data: { revision: 4 } })
    expect(mocks.execute).toHaveBeenLastCalledWith({
      command: 'lab',
      args: ['get'],
      timeout: 30_000,
      forceRefresh: false,
    })
    await call(IPC.IPC_LAB_GET, { kind: 'unit', id: 'unit-1', forceRefresh: true })
    expect(mocks.execute).toHaveBeenLastCalledWith({
      command: 'lab',
      args: ['get', '--kind', 'unit', '--id', 'unit-1'],
      timeout: 30_000,
      forceRefresh: true,
    })
  })

  it('get 拒绝非法 kind、缺失 id 与 all/id 组合', async () => {
    for (const params of [{ kind: 'room' }, { kind: 'unit' }, { kind: 'all', id: 'x' }]) {
      expect(await call(IPC.IPC_LAB_GET, params)).toMatchObject({ success: false })
    }
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('upsert 必须显式确认，并以内联 JSON 构造 item-upsert', async () => {
    expect(await call(IPC.IPC_LAB_UPSERT_ITEM, { unitId: 'unit-1', item })).toMatchObject({
      success: false,
      error: expect.stringContaining('confirmation'),
    })
    expect(mocks.execute).not.toHaveBeenCalled()

    expect(
      await call(IPC.IPC_LAB_UPSERT_ITEM, { unitId: 'unit-1', item, confirmed: true }),
    ).toMatchObject({ success: true })
    const command = mocks.execute.mock.calls[0][0]
    expect(command).toMatchObject({ command: 'lab' })
    expect(command.args.slice(0, 3)).toEqual(['item-upsert', '--unit-id', 'unit-1'])
    expect(command.args).toContain('--operator')
    expect(JSON.parse(command.args[command.args.indexOf('--item') + 1])).toEqual(item)
  })

  it('upsert 拒绝空名称、负数量、未知状态与非法 id', async () => {
    for (const bad of [
      { ...item, name: ' ' },
      { ...item, quantity: -1 },
      { ...item, status: 'unknown' },
      { ...item, id: '../escape' },
    ]) {
      expect(
        await call(IPC.IPC_LAB_UPSERT_ITEM, { unitId: 'unit-1', item: bad, confirmed: true }),
      ).toMatchObject({ success: false })
    }
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('delete 必须二次确认，合法参数构造 item-delete', async () => {
    expect(
      await call(IPC.IPC_LAB_ITEM_DELETE, { unitId: 'unit-1', itemId: 'item-1' }),
    ).toMatchObject({ success: false })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(
      await call(IPC.IPC_LAB_ITEM_DELETE, {
        unitId: 'unit-1',
        itemId: 'item-1',
        confirmed: true,
      }),
    ).toMatchObject({ success: true })
    expect(mocks.execute.mock.calls[0][0].args).toEqual([
      'item-delete',
      '--unit-id',
      'unit-1',
      '--item-id',
      'item-1',
      '--operator',
      'teacher',
    ])
  })

  it('check-experiment 只读并校验 experimentId', async () => {
    expect(await call(IPC.IPC_LAB_CHECK_EXPERIMENT, '')).toMatchObject({ success: false })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(await call(IPC.IPC_LAB_CHECK_EXPERIMENT, 'exp-1')).toMatchObject({ success: true })
    expect(mocks.execute.mock.calls[0][0].args).toEqual([
      'check-experiment',
      '--experiment-id',
      'exp-1',
    ])
  })

  it('CLI 失败转成统一错误信封并保留错误文本', async () => {
    mocks.execute.mockResolvedValueOnce({
      success: false,
      data: null,
      stderr: '台账不存在，请先运行 eaa lab init',
      exitCode: 1,
    })
    expect(await call(IPC.IPC_LAB_GET)).toMatchObject({
      success: false,
      error: '台账不存在，请先运行 eaa lab init',
    })
  })

  it('desktop import 先复制到 lab-imports，再用相对路径 dry-run 且清理暂存', async () => {
    const source = path.resolve('C:\\selected', 'lab.json')
    mocks.fsp.realpath.mockResolvedValueOnce(source)
    expect(await call(IPC.IPC_LAB_IMPORT_PREVIEW, source)).toMatchObject({ success: true })
    const staged = mocks.fsp.copyFile.mock.calls[0][1] as string
    expect(path.dirname(staged)).toBe(path.join('C:\\eaa-data', 'lab-imports'))
    expect(mocks.execute.mock.calls[0][0].args).toEqual([
      'import',
      '--file',
      path.join('lab-imports', path.basename(staged)),
      '--dry-run',
    ])
    expect(mocks.fsp.rm).toHaveBeenCalledWith(staged, { force: true })
  })

  it('WebUI import 只接受 opaque fileId，并在主进程解析上传路径', async () => {
    const outside = path.resolve('C:\\secret', 'lab.json')
    expect(await callEvent(IPC.IPC_LAB_IMPORT_PREVIEW, { webUi: true }, outside)).toMatchObject({
      success: false,
      error: expect.stringContaining('opaque fileId'),
    })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.fsp.copyFile).not.toHaveBeenCalled()

    expect(await callEvent(IPC.IPC_LAB_IMPORT_PREVIEW, { webUi: true, clientId: 'client-a' }, 'f_valid')).toMatchObject({
      success: true,
    })
    expect(mocks.resolveUploadedFile).toHaveBeenCalledWith('f_valid', {
      ownerClientId: 'client-a',
      uploadsDir: path.join('C:\\app-data', 'webui-uploads'),
    })
    expect(mocks.execute.mock.calls[0][0].args).toContain('--dry-run')
  })

  it('import-apply 要求确认，校验计划并以内联 JSON 构造 apply', async () => {
    expect(await call(IPC.IPC_LAB_IMPORT_APPLY, { plan })).toMatchObject({ success: false })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(await call(IPC.IPC_LAB_IMPORT_APPLY, { plan, confirmed: true })).toMatchObject({
      success: true,
    })
    expect(mocks.execute.mock.calls[0][0].args).toEqual(['apply', '--plan', JSON.stringify(plan)])
  })
})
