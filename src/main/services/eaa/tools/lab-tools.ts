// =============================================================
// EAA Lab — 实验室台账工具
// Rust CLI 是唯一写入者。查询工具只读；导入、补缺和器材写入必须经过教师点击确认。
// 实验室台账不含学生数据，但仍统一走 AgentTool / MCP 工具包装与隐私执行链。
// =============================================================

import { randomUUID } from 'node:crypto'
import { copyFile, mkdir } from 'node:fs/promises'
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { EAAResult } from '@main/services/eaa-bridge'
import type { AgentTool } from '@main/services/llm-contracts'
import { Type } from 'typebox'
import { eaaBridge } from '../../eaa-bridge'
import { requireLabEnabled } from '../../lab/lab-switch'
import { resolveAppDataDir } from '../../paths'
import { requireTeacherConfirm } from '../../teacher-confirm'
import { sanitizeArg } from './sanitize'
import { assertEaaSuccess, clampToolLimit, jsonResult } from './shared'

const itemParams = Type.Object(
  {
    id: Type.String({ description: '器材唯一 ID；同一台账内不得重复' }),
    name: Type.String({ description: '器材名称，如 试管' }),
    spec: Type.Optional(Type.String({ description: '规格，如 20ml；未知时留空' })),
    quantity: Type.Number({ minimum: 0, description: '数量，必须为非负有限数' }),
    unit: Type.String({ description: '计量单位，如 支、瓶、套' }),
    status: Type.Union([Type.Literal('ok'), Type.Literal('missing')], {
      description: 'ok=已在库且可用；missing=缺口',
    }),
    note: Type.Optional(
      Type.String({ description: '复核说明；推断信息写在这里，不得冒充确定数据' }),
    ),
    standardRefs: Type.Optional(
      Type.Array(Type.String(), { description: '已登记标准库引用 ID；没有则省略' }),
    ),
  },
  { additionalProperties: true, description: '完整器材记录；扩展字段会由 Rust 台账原样保留' },
)

const unitIdParam = Type.String({ description: '柜体/单元 ID，先用 lab_get_unit 核对' })
const experimentIdParam = Type.String({ description: '实验 ID，先用只读台账数据核对' })

export const labListRoomsParams = Type.Object({})

export const labGetUnitParams = Type.Object({
  unit_id: unitIdParam,
})

export const labSearchItemsParams = Type.Object({
  query: Type.String({ description: '器材名称、规格、备注或柜体名称关键词' }),
  room_id: Type.Optional(Type.String({ description: '只搜索指定房间' })),
  status: Type.Optional(
    Type.Union([Type.Literal('ok'), Type.Literal('missing')], { description: '按库存状态过滤' }),
  ),
  limit: Type.Optional(Type.Number({ description: '最多返回条数，默认 50，范围 1..1000' })),
})

export const labImportSourceParams = Type.Object({
  file_path: Type.String({
    description:
      '实验室台账 JSON 文件路径。相对路径基于 EAA 数据目录；外部绝对路径会在教师确认后复制到 lab-imports/。不接受 @file 语法。',
  }),
})

export const labFillGapsParams = Type.Object({
  experiment_id: experimentIdParam,
  unit_id: unitIdParam,
  item: itemParams,
})

export const labCheckExperimentParams = Type.Object({
  experiment_id: experimentIdParam,
})

export const labUpsertItemParams = Type.Object({
  unit_id: unitIdParam,
  item: itemParams,
})

type LabResult = EAAResult<unknown>

async function runLab(args: string[], signal?: AbortSignal): Promise<LabResult> {
  requireLabEnabled()
  const command = { command: 'lab', args, jsonOutput: true }
  return signal ? eaaBridge.execute(command, { signal }) : eaaBridge.execute(command)
}

async function labData<T>(args: string[], label: string, signal?: AbortSignal): Promise<T> {
  const result = await runLab(args, signal)
  assertEaaSuccess(result, label)
  return result.data as T
}

function requireId(value: string, label: string): void {
  if (!value.trim()) throw new Error(`${label} 不能为空`)
  sanitizeArg(value)
}

function jsonValue(value: unknown): string {
  return JSON.stringify(value)
}

function itemCommand(unitId: string, item: unknown): string[] {
  return ['item-upsert', '--unit-id', unitId, '--item', jsonValue(item), '--operator', 'teacher']
}

interface LedgerItem {
  unitId: string
  unitName: string
  roomId: string
  layerId: string
  item: {
    id: string
    name: string
    spec?: string
    note?: string
    status?: string
    [key: string]: unknown
  }
}

interface LabLedger {
  rooms?: Array<{ id: string; name?: string; [key: string]: unknown }>
  units?: Array<{
    id: string
    roomId: string
    name?: string
    code?: string
    layers?: Array<{
      id: string
      items?: Array<{ id: string; name: string; [key: string]: unknown }>
    }>
  }>
}

function flattenItems(data: LabLedger): LedgerItem[] {
  const rows: LedgerItem[] = []
  for (const unit of data.units ?? []) {
    for (const layer of unit.layers ?? []) {
      for (const item of layer.items ?? []) {
        rows.push({
          unitId: unit.id,
          unitName: unit.name ?? unit.code ?? '',
          roomId: unit.roomId,
          layerId: layer.id,
          item: item as LedgerItem['item'],
        })
      }
    }
  }
  return rows
}

/** CLI 的 cwd 是 EAA_DATA_DIR；外部文件先复制到受控数据目录，绝不把上传绝对路径交给 CLI。 */
async function stageImportPath(filePath: string): Promise<{ source: string; staged: boolean }> {
  if (!filePath.trim() || filePath.startsWith('@')) {
    throw new Error('file_path 必须是非空的台账 JSON 文件路径，不能使用 @file 语法')
  }
  const dataDir = resolve(eaaBridge.getDataDir())
  const candidate = isAbsolute(filePath) ? resolve(filePath) : resolve(dataDir, filePath)
  const rel = relative(dataDir, candidate)
  const insideDataDir = rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  if (insideDataDir) {
    return { source: rel.split(sep).join('/'), staged: false }
  }
  if (!isAbsolute(filePath)) {
    throw new Error('相对 file_path 必须位于 EAA 数据目录内，且不能包含 ..')
  }

  const uploadsRoot = resolve(resolveAppDataDir(), 'webui-uploads')
  const uploadRelative = relative(uploadsRoot, candidate)
  const insideUploads =
    uploadRelative !== '..' && !uploadRelative.startsWith(`..${sep}`) && !isAbsolute(uploadRelative)
  if (!insideUploads) {
    throw new Error('外部绝对 file_path 必须位于 WebUI 受控上传目录内')
  }

  const importDir = resolve(dataDir, 'lab-imports')
  await mkdir(importDir, { recursive: true })
  const source = `lab-imports/${randomUUID()}${extname(basename(filePath))}`
  await copyFile(candidate, resolve(dataDir, source))
  return { source, staged: true }
}

export const labListRoomsTool: AgentTool<typeof labListRoomsParams> = {
  name: 'lab_list_rooms',
  label: '列出实验室房间',
  description: '只读列出实验室台账中的全部房间。用于查房间 ID、楼层和尺寸，不写入数据。',
  parameters: labListRoomsParams,
  execute: async (_toolCallId, _params, signal) => {
    const ledger = await labData<LabLedger>(['get'], '读取实验室房间失败', signal)
    return jsonResult({ rooms: ledger.rooms ?? [] }, '已读取实验室房间')
  },
}

export const labGetUnitTool: AgentTool<typeof labGetUnitParams> = {
  name: 'lab_get_unit',
  label: '读取实验室柜体',
  description: '按 unit_id 只读获取柜体、分层和器材完整结构。未知扩展字段会保留在结果中。',
  parameters: labGetUnitParams,
  execute: async (_toolCallId, params, signal) => {
    requireId(params.unit_id, 'unit_id')
    const unit = await labData<unknown>(
      ['get', '--kind', 'unit', '--id', params.unit_id],
      '读取实验室柜体失败',
      signal,
    )
    return jsonResult(unit, `已读取柜体 ${params.unit_id}`)
  },
}

export const labSearchItemsTool: AgentTool<typeof labSearchItemsParams> = {
  name: 'lab_search_items',
  label: '搜索实验室器材',
  description: '只读搜索器材名称、规格、备注和柜体名称，可按房间与库存状态过滤。',
  parameters: labSearchItemsParams,
  execute: async (_toolCallId, params, signal) => {
    const query = params.query.trim().toLowerCase()
    if (!query) throw new Error('query 不能为空')
    if (params.room_id !== undefined) requireId(params.room_id, 'room_id')
    const ledger = await labData<LabLedger>(['get'], '搜索实验室器材失败', signal)
    const matches = flattenItems(ledger).filter((row) => {
      if (params.room_id !== undefined && row.roomId !== params.room_id) return false
      if (params.status !== undefined && row.item.status !== params.status) return false
      return [row.item.name, row.item.spec, row.item.note, row.unitName]
        .filter((value): value is string => typeof value === 'string')
        .some((value) => value.toLowerCase().includes(query))
    })
    const limit = Number(clampToolLimit(params.limit, 50))
    return jsonResult(
      {
        query: params.query,
        total: matches.length,
        showing: Math.min(limit, matches.length),
        items: matches.slice(0, limit),
      },
      `找到 ${matches.length} 件器材`,
    )
  },
}

export const labImportSourceTool: AgentTool<typeof labImportSourceParams> = {
  name: 'lab_import_source',
  label: '导入实验室资料',
  description:
    '导入实验室台账 JSON：先校验并生成计划，再以当前 revision 原子应用。必须弹窗等待教师确认；取消不复制文件、不写入。',
  parameters: labImportSourceParams,
  execute: async (_toolCallId, params, signal) => {
    // 先看总开关再弹教师确认:实验室关着时不该让教师确认完才失败。
    requireLabEnabled()
    await requireTeacherConfirm(
      { kind: 'lab-write', detail: `导入实验室资料：${params.file_path}` },
      signal,
    )
    const { source } = await stageImportPath(params.file_path)
    const preview = await labData<{ plan?: unknown; status?: string }>(
      ['import', '--file', source, '--dry-run'],
      '预览实验室导入失败',
      signal,
    )
    if (!preview.plan || typeof preview.plan !== 'object') {
      throw new Error('实验室导入预览缺少 plan，未写入')
    }
    const applied = await labData<unknown>(
      ['apply', '--plan', jsonValue(preview.plan)],
      '应用实验室导入失败',
      signal,
    )
    return jsonResult({ source, preview, applied }, '已确认并导入实验室资料')
  },
}

export const labFillGapsTool: AgentTool<typeof labFillGapsParams> = {
  name: 'lab_fill_gaps',
  label: '补齐实验器材缺口',
  description:
    '先核对实验缺口，教师确认后写入一件器材，再重新核对。取消只保留只读核对，不写入任何器材。',
  parameters: labFillGapsParams,
  execute: async (_toolCallId, params, signal) => {
    requireLabEnabled()
    requireId(params.experiment_id, 'experiment_id')
    requireId(params.unit_id, 'unit_id')
    const before = await labData<unknown>(
      ['check-experiment', '--experiment-id', params.experiment_id],
      '核对实验缺口失败',
      signal,
    )
    await requireTeacherConfirm(
      {
        kind: 'lab-write',
        detail: `为实验 ${params.experiment_id} 补齐器材 ${params.item.name}（${params.item.id}）到柜体 ${params.unit_id}`,
      },
      signal,
    )
    const written = await labData<unknown>(
      itemCommand(params.unit_id, params.item),
      '写入缺口器材失败',
      signal,
    )
    const after = await labData<unknown>(
      ['check-experiment', '--experiment-id', params.experiment_id],
      '复核实验缺口失败',
      signal,
    )
    return jsonResult({ before, written, after }, '已确认写入器材并复核实验缺口')
  },
}

export const labCheckExperimentTool: AgentTool<typeof labCheckExperimentParams> = {
  name: 'lab_check_experiment',
  label: '核对实验器材缺口',
  description: '只读比较实验需求与可用库存，返回逐项需求和缺口；不会自动补货或修改台账。',
  parameters: labCheckExperimentParams,
  execute: async (_toolCallId, params, signal) => {
    requireId(params.experiment_id, 'experiment_id')
    const result = await labData<unknown>(
      ['check-experiment', '--experiment-id', params.experiment_id],
      '核对实验失败',
      signal,
    )
    return jsonResult(result, `已核对实验 ${params.experiment_id}`)
  },
}

export const labUpsertItemTool: AgentTool<typeof labUpsertItemParams> = {
  name: 'lab_upsert_item',
  label: '写入实验室器材',
  description:
    '在指定柜体中新建或替换器材。应用弹出教师确认，只有点击确认才调用 Rust 写入；取消则台账保持不变。',
  parameters: labUpsertItemParams,
  execute: async (_toolCallId, params, signal) => {
    requireLabEnabled()
    requireId(params.unit_id, 'unit_id')
    await requireTeacherConfirm(
      {
        kind: 'lab-write',
        detail: `写入器材 ${params.item.name}（${params.item.id}）到柜体 ${params.unit_id}`,
      },
      signal,
    )
    const result = await labData<unknown>(
      itemCommand(params.unit_id, params.item),
      '写入实验室器材失败',
      signal,
    )
    return jsonResult(result, '已确认写入实验室器材')
  },
}

export const labReadTools = [
  labListRoomsTool,
  labGetUnitTool,
  labSearchItemsTool,
  labCheckExperimentTool,
] as const

export const labWriteTools = [labImportSourceTool, labFillGapsTool, labUpsertItemTool] as const
