import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Check } from 'typebox/value'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  labCheckExperimentParams,
  labCheckExperimentTool,
  labFillGapsParams,
  labFillGapsTool,
  labGetUnitParams,
  labGetUnitTool,
  labImportSourceParams,
  labImportSourceTool,
  labListRoomsParams,
  labListRoomsTool,
  labSearchItemsParams,
  labSearchItemsTool,
  labUpsertItemParams,
  labUpsertItemTool,
} from '../../src/main/services/eaa/tools/lab-tools'
import { tempDirAsync } from './helpers/temp-dir'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  getDataDir: vi.fn(),
  requireTeacherConfirm: vi.fn(),
  /** general.labEnabled 的替身值;默认开启 */
  labEnabled: true as boolean,
}))

vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.execute, getDataDir: mocks.getDataDir },
}))

vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ general: { labEnabled: mocks.labEnabled } }) },
}))

vi.mock('../../src/main/services/teacher-confirm', () => ({
  requireTeacherConfirm: mocks.requireTeacherConfirm,
}))

vi.mock('../../src/main/services/paths', () => ({
  resolveAppDataDir: () => sourceDir,
}))

const item = {
  id: 'item-1',
  name: '试管',
  spec: '20ml',
  quantity: 2,
  unit: '支',
  status: 'ok' as const,
  note: '',
  standardRefs: [],
  vendorExtension: { keep: true },
}

function ok(data: unknown) {
  return { success: true, data, stderr: '', exitCode: 0 }
}

function resultJson(result: { content: Array<{ type: string; text?: string }> }): any {
  const block = result.content[0]
  if (block?.type !== 'text' || typeof block.text !== 'string') {
    throw new Error('expected text tool result')
  }
  return JSON.parse(block.text)
}

let dir: string
let sourceDir: string

beforeEach(async () => {
  vi.clearAllMocks()
  dir = await tempDirAsync('eaa-lab-tools-')
  sourceDir = await tempDirAsync('eaa-lab-source-')
  mocks.getDataDir.mockReturnValue(dir)
  mocks.requireTeacherConfirm.mockResolvedValue(undefined)
  mocks.labEnabled = true
})

describe('lab 工具参数', () => {
  it('七个工具都有 TypeBox schema，并拒绝缺参/错类型', () => {
    expect(Check(labListRoomsParams, {})).toBe(true)
    expect(Check(labGetUnitParams, { unit_id: 'u-1' })).toBe(true)
    expect(Check(labGetUnitParams, {})).toBe(false)
    expect(Check(labSearchItemsParams, { query: '试管', limit: 10 })).toBe(true)
    expect(Check(labSearchItemsParams, { query: 3 })).toBe(false)
    expect(Check(labImportSourceParams, { file_path: 'lab.json' })).toBe(true)
    expect(Check(labImportSourceParams, {})).toBe(false)
    expect(Check(labFillGapsParams, { experiment_id: 'e-1', unit_id: 'u-1', item })).toBe(true)
    expect(Check(labFillGapsParams, { experiment_id: 'e-1', unit_id: 'u-1' })).toBe(false)
    expect(Check(labCheckExperimentParams, { experiment_id: 'e-1' })).toBe(true)
    expect(Check(labUpsertItemParams, { unit_id: 'u-1', item })).toBe(true)
    expect(Check(labUpsertItemParams, { unit_id: 'u-1', item: { ...item, quantity: -1 } })).toBe(
      false,
    )
  })
})

describe('lab 只读工具命令', () => {
  it('list_rooms / get_unit / check_experiment 构造 lab JSON 命令并序列化结果', async () => {
    mocks.execute.mockResolvedValueOnce(ok({ rooms: [{ id: 'room-1' }] }))
    const rooms = await labListRoomsTool.execute('1', {})
    expect(mocks.execute).toHaveBeenLastCalledWith({
      command: 'lab',
      args: ['get'],
      jsonOutput: true,
    })
    expect(resultJson(rooms)).toEqual({ rooms: [{ id: 'room-1' }] })

    mocks.execute.mockResolvedValueOnce(ok({ id: 'u-1', layers: [] }))
    await labGetUnitTool.execute('2', { unit_id: 'u-1' })
    expect(mocks.execute).toHaveBeenLastCalledWith({
      command: 'lab',
      args: ['get', '--kind', 'unit', '--id', 'u-1'],
      jsonOutput: true,
    })

    mocks.execute.mockResolvedValueOnce(ok({ ready: false, shortages: [] }))
    const check = await labCheckExperimentTool.execute('3', { experiment_id: 'exp-1' })
    expect(mocks.execute).toHaveBeenLastCalledWith({
      command: 'lab',
      args: ['check-experiment', '--experiment-id', 'exp-1'],
      jsonOutput: true,
    })
    expect(resultJson(check)).toEqual({ ready: false, shortages: [] })
  })

  it('search_items 从完整台账过滤名称/规格/备注/柜体并限制结果数', async () => {
    mocks.execute.mockResolvedValue(
      ok({
        units: [
          {
            id: 'u-1',
            roomId: 'room-1',
            name: '药品柜',
            layers: [
              {
                id: 'layer-1',
                items: [item, { ...item, id: 'item-2', name: '烧杯', status: 'missing' }],
              },
            ],
          },
        ],
      }),
    )
    const result = await labSearchItemsTool.execute('1', { query: '20ml', limit: 1 })
    expect(mocks.execute).toHaveBeenCalledWith({
      command: 'lab',
      args: ['get'],
      jsonOutput: true,
    })
    expect(resultJson(result)).toMatchObject({ total: 2, showing: 1 })
    expect(resultJson(result).items[0].item.id).toBe('item-1')
  })

  it('CLI 错误原样抛出，不返回成功空结果', async () => {
    mocks.execute.mockResolvedValue({
      success: false,
      data: null,
      stderr: '台账损坏',
      exitCode: 1,
    })
    await expect(labListRoomsTool.execute('1', {})).rejects.toThrow('读取实验室房间失败: 台账损坏')
  })
})

describe('lab 写入工具教师确认', () => {
  it('upsert_item 取消时不调用 CLI；确认后才写且 operator=teacher', async () => {
    mocks.requireTeacherConfirm.mockRejectedValueOnce(new Error('教师取消了实验室写入，实验室台账未更改'))
    await expect(
      labUpsertItemTool.execute('1', { unit_id: 'u-1', item }),
    ).rejects.toThrow('实验室台账未更改')
    expect(mocks.execute).not.toHaveBeenCalled()

    mocks.execute.mockResolvedValueOnce(ok({ status: 'changed', revision: 2 }))
    const result = await labUpsertItemTool.execute('2', { unit_id: 'u-1', item })
    expect(mocks.requireTeacherConfirm).toHaveBeenLastCalledWith(
      { kind: 'lab-write', detail: expect.stringContaining('试管') },
      undefined,
    )
    expect(mocks.execute).toHaveBeenCalledWith({
      command: 'lab',
      args: [
        'item-upsert',
        '--unit-id',
        'u-1',
        '--item',
        JSON.stringify(item),
        '--operator',
        'teacher',
      ],
      jsonOutput: true,
    })
    expect(resultJson(result)).toEqual({ status: 'changed', revision: 2 })
  })

  it('fill_gaps 先只读核对，确认后写入并复核', async () => {
    mocks.execute
      .mockResolvedValueOnce(ok({ ready: false }))
      .mockResolvedValueOnce(ok({ status: 'changed' }))
      .mockResolvedValueOnce(ok({ ready: true }))
    const result = await labFillGapsTool.execute('1', {
      experiment_id: 'exp-1',
      unit_id: 'u-1',
      item,
    })
    expect(mocks.execute.mock.calls.map(([cmd]) => cmd.args.slice(0, 2))).toEqual([
      ['check-experiment', '--experiment-id'],
      ['item-upsert', '--unit-id'],
      ['check-experiment', '--experiment-id'],
    ])
    expect(mocks.requireTeacherConfirm).toHaveBeenCalledWith(
      { kind: 'lab-write', detail: expect.stringContaining('exp-1') },
      undefined,
    )
    expect(resultJson(result)).toEqual({
      before: { ready: false },
      written: { status: 'changed' },
      after: { ready: true },
    })
  })

  it('fill_gaps 取消时只有只读核对，没有写入命令', async () => {
    mocks.execute.mockResolvedValueOnce(ok({ ready: false }))
    mocks.requireTeacherConfirm.mockRejectedValueOnce(new Error('教师取消了实验室写入，实验室台账未更改'))
    await expect(
      labFillGapsTool.execute('1', { experiment_id: 'exp-1', unit_id: 'u-1', item }),
    ).rejects.toThrow('实验室台账未更改')
    expect(mocks.execute).toHaveBeenCalledTimes(1)
    expect(mocks.execute.mock.calls[0][0].args[0]).toBe('check-experiment')
  })

  it('import_source 取消时不复制外部文件；确认后复制到 lab-imports 并预览/应用', async () => {
    const uploads = join(sourceDir, 'webui-uploads')
    await mkdir(uploads, { recursive: true })
    const source = join(uploads, 'outside.json')
    await writeFile(source, JSON.stringify({ schemaVersion: 1 }), 'utf8')
    mocks.requireTeacherConfirm.mockRejectedValueOnce(new Error('教师取消了实验室写入，实验室台账未更改'))
    await expect(labImportSourceTool.execute('1', { file_path: source })).rejects.toThrow(
      '实验室台账未更改',
    )
    expect(mocks.execute).not.toHaveBeenCalled()
    await expect(readdir(join(dir, 'lab-imports'))).rejects.toThrow()

    const plan = { planId: 'plan_1', baseRevision: 0, operations: [], data: {} }
    mocks.execute
      .mockResolvedValueOnce(ok({ status: 'preview', plan }))
      .mockResolvedValueOnce(ok({ status: 'applied', revision: 1 }))
    const result = await labImportSourceTool.execute('2', { file_path: source })
    const previewCommand = mocks.execute.mock.calls[0][0]
    expect(previewCommand.args[0]).toBe('import')
    expect(previewCommand.args[1]).toBe('--file')
    expect(previewCommand.args[2]).toMatch(/^lab-imports\/[^/]+\.json$/)
    expect(previewCommand.args[3]).toBe('--dry-run')
    expect(mocks.execute.mock.calls[1][0]).toEqual({
      command: 'lab',
      args: ['apply', '--plan', JSON.stringify(plan)],
      jsonOutput: true,
    })
    expect(await readFile(join(dir, previewCommand.args[2]), 'utf8')).toBe(
      JSON.stringify({ schemaVersion: 1 }),
    )
    expect(resultJson(result).applied).toEqual({ status: 'applied', revision: 1 })
  })

  it('import_source 拒绝数据目录外的相对路径', async () => {
    await expect(labImportSourceTool.execute('1', { file_path: '../escape.json' })).rejects.toThrow(
      '相对 file_path',
    )
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('import_source 拒绝受控上传目录外的绝对路径', async () => {
    const source = join(sourceDir, 'private.json')
    await writeFile(source, '{}', 'utf8')
    await expect(labImportSourceTool.execute('1', { file_path: source })).rejects.toThrow(
      '受控上传目录',
    )
    expect(mocks.execute).not.toHaveBeenCalled()
  })
})

describe('实验室管理总开关(general.labEnabled)', () => {
  it('关闭时读写工具都在调用 CLI 之前拒绝,写工具不弹教师确认', async () => {
    mocks.labEnabled = false
    const rejected = '实验室已在设置里关闭'
    await expect(labListRoomsTool.execute('1', {})).rejects.toThrow(rejected)
    await expect(labCheckExperimentTool.execute('2', { experiment_id: 'exp-1' })).rejects.toThrow(
      rejected,
    )
    await expect(labUpsertItemTool.execute('3', { unit_id: 'u-1', item })).rejects.toThrow(rejected)
    await expect(labImportSourceTool.execute('4', { file_path: 'lab.json' })).rejects.toThrow(
      rejected,
    )
    expect(mocks.execute).not.toHaveBeenCalled()
    // 教师不该在确认框点了确认之后才发现实验室是关着的
    expect(mocks.requireTeacherConfirm).not.toHaveBeenCalled()
  })
})
