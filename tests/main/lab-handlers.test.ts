import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabImportPlan } from '../../src/shared/api/lab'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  getDataDir: vi.fn(() => 'C:\\eaa-data'),
  /** general.labEnabled 的替身值;默认开启 */
  labEnabled: true as boolean,
  resolveUploadedFile: vi.fn(async () => ({ path: 'C:\\app-data\\webui-uploads\\lab.json', name: 'lab.json', size: 100 })),
  downloads: {
    requireFinalize: vi.fn(),
    resolveDestination: vi.fn(() => 'C:\\app-data\\webui-downloads\\lab.json'),
    finalize: vi.fn(async () => ({
      ticket: 't1',
      url: '/download/t1',
      filename: 'lab.json',
      mimeType: 'application/json',
      expiresAt: 1,
    })),
    cancel: vi.fn(),
  },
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
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ general: { labEnabled: mocks.labEnabled } }) },
}))
vi.mock('../../src/main/services/webui/file-plane', () => ({
  isOpaqueFileId: (value: unknown) => typeof value === 'string' && value.startsWith('f_'),
  resolveUploadedFile: mocks.resolveUploadedFile,
}))
vi.mock('../../src/main/services/webui/downloads', () => ({
  getDownloadService: () => mocks.downloads,
  isDownloadReference: (value: unknown) =>
    typeof value === 'string' && value.startsWith('download:'),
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
    mocks.labEnabled = true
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

  it('init 在台账已存在时按成功返回(status: existing),不覆盖任何东西', async () => {
    // CLI 的 lab init 只创建、绝不覆盖:别的窗口或手机刚初始化过(或页面还停在旧状态)时,
    // 它会报「已存在」退出。对页面来说初始化要的是「确保已初始化」——台账读得出来就算成功。
    // 按子命令分流而不是按调用顺序:用例不依赖「init 之后一定还会读一次」
    mocks.execute.mockImplementation(async (command: { args: string[] }) =>
      command.args[0] === 'init'
        ? {
            success: false,
            data: null,
            stderr:
              '错误: Validation failed: 初始化失败（文件可能已存在）C:\\eaa-data\\lab\\lab.json: 当文件已存在时，无法创建该文件。 (os error 183)',
            exitCode: 1,
          }
        : { success: true, data: { revision: 7 }, stderr: '', exitCode: 0 },
    )
    expect(await call(IPC.IPC_LAB_INIT, true)).toEqual({
      success: true,
      data: { status: 'existing', revision: 7 },
    })
    expect(mocks.execute).toHaveBeenNthCalledWith(1, {
      command: 'lab',
      args: ['init'],
      timeout: 30_000,
      forceRefresh: false,
    })
    // 兜底的那次读取必须绕过读缓存:缓存的旧结果说明不了「现在读得出来」
    expect(mocks.execute).toHaveBeenNthCalledWith(2, {
      command: 'lab',
      args: ['get'],
      timeout: 30_000,
      forceRefresh: true,
    })
  })

  it('init 失败且台账也读不出来时,原样返回失败,不装成功', async () => {
    mocks.execute.mockImplementation(async () => ({
      success: false,
      data: null,
      stderr: '错误: Validation failed: 初始化失败',
      exitCode: 1,
    }))
    expect(await call(IPC.IPC_LAB_INIT, true)).toMatchObject({
      success: false,
      error: expect.stringContaining('初始化失败'),
    })
    expect(mocks.execute).toHaveBeenCalledTimes(2)
  })

  it('get 遇到还没初始化的台账:不报成故障,失败信封带 ledger_missing', async () => {
    // 第一次进实验室页都会经过这里。判断依据是台账文件在不在,不比对 CLI 的报错文案
    mocks.execute.mockResolvedValueOnce({
      success: false,
      data: null,
      stderr: '错误: Validation failed: 台账不存在: C:\\eaa-data\\lab\\lab.json；请先运行 eaa lab init',
      exitCode: 1,
    })
    mocks.fsp.stat.mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
    expect(await call(IPC.IPC_LAB_GET)).toMatchObject({
      success: false,
      code: 'ledger_missing',
      error: expect.stringContaining('台账不存在'),
    })
    expect(mocks.fsp.stat).toHaveBeenCalledWith(path.join('C:\\eaa-data', 'lab', 'lab.json'))
  })

  it('get 读不出来但台账文件还在(损坏、版本不符):照常报失败,不带 code', async () => {
    mocks.execute.mockResolvedValueOnce({
      success: false,
      data: null,
      stderr: '错误: Validation failed: 损坏的实验室 JSON C:\\eaa-data\\lab\\lab.json: expected value',
      exitCode: 1,
    })
    const result = await call<{ success: boolean; code?: string; error?: string }>(
      IPC.IPC_LAB_GET,
    )
    expect(result.success).toBe(false)
    expect(result.code).toBeUndefined()
    expect(result.error).toContain('损坏的实验室 JSON')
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

  it('get 裁掉 changes 的 before/after 全量快照，只留元信息', async () => {
    mocks.execute.mockResolvedValueOnce({
      success: true,
      data: {
        schemaVersion: 1,
        revision: 7,
        buildings: [],
        floors: [],
        rooms: [],
        units: [],
        experiments: [],
        sources: [],
        standardRefs: [],
        changes: [
          {
            id: 'chg_1',
            kind: 'item-upsert',
            operator: 'teacher',
            timestamp: '2026-12-04T00:00:00Z',
            baseRevision: 6,
            resultRevision: 7,
            undoneBy: null,
            before: { units: [{ id: 'u1' }] },
            after: { units: [{ id: 'u1' }] },
          },
        ],
      },
      stderr: '',
      exitCode: 0,
    })
    const result = await call<{ data: { changes: Array<Record<string, unknown>> } }>(
      IPC.IPC_LAB_GET,
    )
    expect(result.success).toBe(true)
    const change = result.data.changes[0]
    expect(change).toEqual({
      id: 'chg_1',
      kind: 'item-upsert',
      operator: 'teacher',
      timestamp: '2026-12-04T00:00:00Z',
      baseRevision: 6,
      resultRevision: 7,
      undoneBy: null,
    })
    expect(change.before).toBeUndefined()
    expect(change.after).toBeUndefined()
  })

  it('changes 只读，构造 lab changes 并校验 limit', async () => {
    expect(await call(IPC.IPC_LAB_CHANGES)).toMatchObject({ success: true })
    expect(mocks.execute).toHaveBeenLastCalledWith({
      command: 'lab',
      args: ['changes'],
      timeout: 30_000,
      forceRefresh: true,
    })

    await call(IPC.IPC_LAB_CHANGES, { limit: 20 })
    expect(mocks.execute.mock.calls.at(-1)?.[0].args).toEqual(['changes', '--limit', '20'])

    for (const bad of [{ limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: 100_000 }]) {
      expect(await call(IPC.IPC_LAB_CHANGES, bad)).toMatchObject({ success: false })
    }
  })

  it('undo 必须显式确认，并校验 changeId', async () => {
    expect(await call(IPC.IPC_LAB_UNDO, { changeId: 'chg_1' })).toMatchObject({ success: false })
    expect(mocks.execute).not.toHaveBeenCalled()

    expect(await call(IPC.IPC_LAB_UNDO, { changeId: '../x', confirmed: true })).toMatchObject({
      success: false,
    })
    expect(mocks.execute).not.toHaveBeenCalled()

    expect(await call(IPC.IPC_LAB_UNDO, { changeId: 'chg_1', confirmed: true })).toMatchObject({
      success: true,
    })
    expect(mocks.execute.mock.calls[0][0].args).toEqual([
      'undo',
      '--change-id',
      'chg_1',
      '--operator',
      'teacher',
    ])
  })

  it('desktop export 先在 dataDir 暂存，再用相对路径导出并复制到目标后清理', async () => {
    const target = path.resolve('C:\\out', 'lab.json')
    expect(await call(IPC.IPC_LAB_EXPORT, { targetPath: target })).toMatchObject({
      success: false,
    })
    expect(mocks.execute).not.toHaveBeenCalled()

    // 相对路径必须被拒（Rust 也只接受 dataDir 下的相对路径，宿主这里先挡住）
    expect(
      await call(IPC.IPC_LAB_EXPORT, { targetPath: 'out/lab.json', confirmed: true }),
    ).toMatchObject({ success: false })
    expect(mocks.execute).not.toHaveBeenCalled()

    expect(
      await call(IPC.IPC_LAB_EXPORT, { targetPath: target, confirmed: true }),
    ).toMatchObject({ success: true })
    const staged = mocks.fsp.copyFile.mock.calls[0][0] as string
    expect(path.dirname(staged)).toBe(path.join('C:\\eaa-data', 'lab-exports'))
    expect(mocks.execute.mock.calls[0][0].args).toEqual([
      'export',
      '--file',
      path.join('lab-exports', path.basename(staged)),
    ])
    expect(mocks.fsp.copyFile).toHaveBeenLastCalledWith(staged, target)
    expect(mocks.fsp.rm).toHaveBeenCalledWith(staged, { force: true })
    expect(mocks.downloads.finalize).not.toHaveBeenCalled()
  })

  it('WebUI export 只接受受控下载引用，成功 finalize、失败 cancel', async () => {
    expect(
      await callEvent(
        IPC.IPC_LAB_EXPORT,
        { webUi: true, clientId: 'client-a' },
        { targetPath: 'C:\\out\\lab.json', confirmed: true },
      ),
    ).toMatchObject({
      success: false,
      error: expect.stringContaining('controlled download reference'),
    })
    expect(mocks.execute).not.toHaveBeenCalled()

    const ok = await callEvent<{ data: { download?: unknown } }>(
      IPC.IPC_LAB_EXPORT,
      { webUi: true, clientId: 'client-a' },
      { targetPath: 'download:t1', confirmed: true },
    )
    expect(ok.success).toBe(true)
    // 台账是敏感数据：写文件前必须把 pending ticket 锁成「必须 finalize」，
    // 否则 autoReady 默认 true，文件一落盘就能被任意 GET 消费。
    expect(mocks.downloads.requireFinalize).toHaveBeenCalledWith('download:t1', 'client-a')
    expect(mocks.downloads.resolveDestination).toHaveBeenCalledWith('download:t1', 'client-a')
    expect(mocks.downloads.finalize).toHaveBeenCalledWith('download:t1', 'client-a')
    expect(ok.data.download).toBeTruthy()

    mocks.execute.mockResolvedValueOnce({
      success: false,
      data: null,
      stderr: '导出失败',
      exitCode: 1,
    })
    const failed = await callEvent(
      IPC.IPC_LAB_EXPORT,
      { webUi: true, clientId: 'client-a' },
      { targetPath: 'download:t2', confirmed: true },
    )
    expect(failed).toMatchObject({ success: false })
    expect(mocks.downloads.cancel).toHaveBeenCalledWith('download:t2', 'client-a')
  })

  it('desktop export 拒绝 NUL 与独立 .. 路径段', async () => {
    // 绝对路径必须按当前平台构造：写死 `C:\...` 在 POSIX 上不是绝对路径，
    // handler 会在路径安全校验之前就以「非绝对路径」拒绝，测不到真正要防的东西。
    const root = path.parse(process.cwd()).root
    const withNul = `${path.resolve('out', 'lab.json')}\u0000.json`
    const traversal = [root, 'out', '..', '..', 'Windows', 'lab.json'].join(path.sep)
    for (const bad of [traversal, withNul]) {
      const result = await call(IPC.IPC_LAB_EXPORT, { targetPath: bad, confirmed: true })
      expect(result).toMatchObject({ success: false })
    }
    expect(mocks.execute).not.toHaveBeenCalled()

    // dialog 选出的规范化路径里 `a..b.json` 是合法文件名，不能误伤
    expect(
      await call(IPC.IPC_LAB_EXPORT, {
        targetPath: path.resolve('out', 'a..b.json'),
        confirmed: true,
      }),
    ).toMatchObject({ success: true })
  })

  it('导出体积超过导入上限时失败，不产出无法再导入的备份', async () => {
    mocks.fsp.stat.mockResolvedValueOnce({ isFile: () => true, size: 300 * 1024 * 1024 })
    const result = await call(IPC.IPC_LAB_EXPORT, {
      targetPath: path.resolve('out', 'lab.json'),
      confirmed: true,
    })
    expect(result).toMatchObject({
      success: false,
      error: expect.stringContaining('无法再导入'),
    })
    // 暂存文件仍然要清掉
    expect(mocks.fsp.rm).toHaveBeenCalled()
    expect(mocks.fsp.copyFile).not.toHaveBeenCalled()
  })

  it('导入上限与 WebUI 上传上限同口径（200MB）', async () => {
    const source = path.resolve('in', 'lab.json')
    mocks.fsp.stat.mockResolvedValueOnce({ isFile: () => true, size: 150 * 1024 * 1024 })
    expect(await call(IPC.IPC_LAB_IMPORT_PREVIEW, source)).toMatchObject({ success: true })

    mocks.fsp.stat.mockResolvedValueOnce({ isFile: () => true, size: 201 * 1024 * 1024 })
    expect(await call(IPC.IPC_LAB_IMPORT_PREVIEW, source)).toMatchObject({
      success: false,
      error: expect.stringContaining('200 MB'),
    })
  })

  it('总开关关闭时,读、写、导出都在调用 CLI 之前拒绝', async () => {
    mocks.labEnabled = false
    const rejected = { success: false, error: expect.stringContaining('实验室已在设置里关闭') }
    expect(await call(IPC.IPC_LAB_GET)).toMatchObject(rejected)
    expect(await call(IPC.IPC_LAB_CHANGES)).toMatchObject(rejected)
    expect(
      await call(IPC.IPC_LAB_UPSERT_ITEM, { unitId: 'unit-1', item, confirmed: true }),
    ).toMatchObject(rejected)
    expect(
      await call(IPC.IPC_LAB_EXPORT, { targetPath: path.resolve('out', 'lab.json'), confirmed: true }),
    ).toMatchObject(rejected)
    expect(await call(IPC.IPC_LAB_IMPORT_PREVIEW, path.resolve('in', 'lab.json'))).toMatchObject(
      rejected,
    )
    // 一次都没落到 Rust 台账上,也不留暂存文件;主进程强制,局域网 / 远程面调 lab:* 也一样被挡
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.fsp.copyFile).not.toHaveBeenCalled()
    expect(mocks.fsp.mkdir).not.toHaveBeenCalled()

    // 重新打开后立即恢复
    mocks.labEnabled = true
    expect(await call(IPC.IPC_LAB_GET)).toMatchObject({ success: true, data: { revision: 4 } })
  })
})
