// =============================================================
// eaa-lab IPC — Rust CLI 是唯一写入者
// 所有写通道要求 confirmed === true，且只能由 UI 提交按钮传入。
// =============================================================

import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type {
  LabData,
  LabDeleteItemParams,
  LabExperimentCheck,
  LabGetParams,
  LabImportApplyParams,
  LabImportApplyResult,
  LabImportPlan,
  LabImportPreview,
  LabInitResult,
  LabItem,
  LabMutationResult,
  LabUpsertItemParams,
} from '@shared/api/lab'
import * as IPC from '@shared/ipc-channels'
import type { IpcMainInvokeEvent } from 'electron'
import { eaaBridge, getErrorMessage } from '../services/eaa-bridge'
import { isOpaqueFileId, resolveUploadedFile } from '../services/webui/file-plane'
import { getWebUploadsDir, handleIpc, isWebUiInvokeEvent } from './handle'

const MAX_IMPORT_BYTES = 20 * 1024 * 1024

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string`)
  }
  return value
}

function validateId(value: unknown, field: string): string {
  const id = requiredString(value, field)
  if (
    id.trim() !== id ||
    id.length > 128 ||
    id === '.' ||
    id === '..' ||
    [...id].some((character) => {
      const code = character.charCodeAt(0)
      return code <= 31 || code === 127 || '/\\:*?"<>|'.includes(character)
    })
  ) {
    throw new Error(`${field} is not a valid id`)
  }
  return id
}

function requireConfirmed(value: unknown): void {
  if (value !== true) throw new Error('explicit user confirmation is required')
}

function requireObject(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} must be a non-null object`)
  }
  return value as Record<string, unknown>
}

function validateItem(value: unknown): LabItem {
  const item = requireObject(value, 'item')
  const standardRefs = item.standardRefs
  if (!Array.isArray(standardRefs) || standardRefs.some((id) => typeof id !== 'string')) {
    throw new Error('item.standardRefs must be an array of strings')
  }
  if (typeof item.quantity !== 'number' || !Number.isFinite(item.quantity) || item.quantity < 0) {
    throw new Error('item.quantity must be a non-negative finite number')
  }
  if (item.status !== 'ok' && item.status !== 'missing') {
    throw new Error('item.status must be ok or missing')
  }
  for (const field of ['name', 'spec', 'unit', 'note'] as const) {
    if (typeof item[field] !== 'string') throw new Error(`item.${field} must be a string`)
  }
  if ((item.name as string).trim().length === 0) {
    throw new Error('item.name must not be blank')
  }
  if ((item.unit as string).trim().length === 0) {
    throw new Error('item.unit must not be blank')
  }
  return {
    ...item,
    id: validateId(item.id, 'item.id'),
    standardRefs: [...standardRefs] as string[],
  } as LabItem
}

async function runLab<T>(args: string[], forceRefresh = false): Promise<T> {
  const result = await eaaBridge.execute<T>({
    command: 'lab',
    args,
    timeout: 30_000,
    forceRefresh,
  })
  if (!result.success) throw new Error(getErrorMessage(result, 'lab command failed'))
  return result.data as T
}

async function resolveImportSource(event: IpcMainInvokeEvent, filePath: unknown): Promise<string> {
  const source = requiredString(filePath, 'filePath')
  let realSource: string
  if (isWebUiInvokeEvent(event)) {
    if (!isOpaqueFileId(source)) throw new Error('WebUI import requires an opaque fileId')
    const clientId = (event as IpcMainInvokeEvent & { clientId?: string }).clientId
    if (!clientId) throw new Error('WebUI import requires a client owner')
    const uploaded = await resolveUploadedFile(source, {
      ownerClientId: clientId,
      uploadsDir: getWebUploadsDir(event),
    })
    realSource = uploaded.path
  } else {
    if (!path.isAbsolute(source)) throw new Error('filePath must be an absolute path')
    realSource = await fsp.realpath(source)
  }
  const stat = await fsp.stat(realSource)
  if (!stat.isFile()) throw new Error('filePath must point to a regular file')
  if (stat.size > MAX_IMPORT_BYTES) throw new Error('JSON import file must be at most 20 MB')
  return realSource
}

function validatePlan(value: unknown): LabImportPlan {
  const plan = requireObject(value, 'plan')
  requiredString(plan.planId, 'plan.planId')
  if (!Number.isSafeInteger(plan.baseRevision) || (plan.baseRevision as number) < 0) {
    throw new Error('plan.baseRevision must be a non-negative integer')
  }
  if (!Array.isArray(plan.operations) || plan.operations.length > 100_000) {
    throw new Error('plan.operations must be an array')
  }
  for (const operation of plan.operations) {
    const row = requireObject(operation, 'plan operation')
    requiredString(row.op, 'plan operation.op')
    requiredString(row.entity, 'plan operation.entity')
    requiredString(row.id, 'plan operation.id')
  }
  const data = requireObject(plan.data, 'plan.data')
  if (data.schemaVersion !== 1) throw new Error('plan.data.schemaVersion must be 1')
  return plan as unknown as LabImportPlan
}

export function registerLabHandlers(): void {
  handleIpc(IPC.IPC_LAB_INIT, async (_event: IpcMainInvokeEvent, confirmed: unknown) => {
    requireConfirmed(confirmed)
    const data = await runLab<LabInitResult>(['init'])
    return { success: true, data }
  })

  handleIpc(IPC.IPC_LAB_GET, async (_event: IpcMainInvokeEvent, params?: LabGetParams) => {
    const query = params === undefined ? {} : requireObject(params, 'params')
    const kind = query.kind ?? 'all'
    if (kind !== 'all' && kind !== 'unit' && kind !== 'item') {
      throw new Error('params.kind must be all, unit, or item')
    }
    if (kind === 'all' && query.id !== undefined) {
      throw new Error('params.id is only valid for unit or item')
    }
    if (kind !== 'all' && query.id === undefined) {
      throw new Error(`params.id is required for kind ${kind}`)
    }
    if (query.forceRefresh !== undefined && typeof query.forceRefresh !== 'boolean') {
      throw new Error('params.forceRefresh must be a boolean')
    }
    const args = ['get']
    if (kind !== 'all') args.push('--kind', kind, '--id', validateId(query.id, 'params.id'))
    const data = await runLab<LabData>(args, query.forceRefresh === true)
    return { success: true, data }
  })

  handleIpc(
    IPC.IPC_LAB_UPSERT_ITEM,
    async (_event: IpcMainInvokeEvent, params: LabUpsertItemParams) => {
      const input = requireObject(params, 'params')
      requireConfirmed(input.confirmed)
      const unitId = validateId(input.unitId, 'unitId')
      const item = validateItem(input.item)
      const data = await runLab<LabMutationResult>([
        'item-upsert',
        '--unit-id',
        unitId,
        '--item',
        JSON.stringify(item),
        '--operator',
        'teacher',
      ])
      return { success: true, data }
    },
  )

  handleIpc(
    IPC.IPC_LAB_ITEM_DELETE,
    async (_event: IpcMainInvokeEvent, params: LabDeleteItemParams) => {
      const input = requireObject(params, 'params')
      requireConfirmed(input.confirmed)
      const unitId = validateId(input.unitId, 'unitId')
      const itemId = validateId(input.itemId, 'itemId')
      const data = await runLab<LabMutationResult>([
        'item-delete',
        '--unit-id',
        unitId,
        '--item-id',
        itemId,
        '--operator',
        'teacher',
      ])
      return { success: true, data }
    },
  )

  handleIpc(IPC.IPC_LAB_CHECK_EXPERIMENT, async (_event: IpcMainInvokeEvent, id: string) => {
    const experimentId = validateId(id, 'experimentId')
    const data = await runLab<LabExperimentCheck>([
      'check-experiment',
      '--experiment-id',
      experimentId,
    ])
    return { success: true, data }
  })

  handleIpc(IPC.IPC_LAB_IMPORT_PREVIEW, async (event: IpcMainInvokeEvent, filePath: string) => {
    const source = await resolveImportSource(event, filePath)
    const dataDir = eaaBridge.getDataDir()
    const importDir = path.join(dataDir, 'lab-imports')
    const stagedPath = path.join(importDir, `${randomUUID()}.json`)
    await fsp.mkdir(importDir, { recursive: true })
    try {
      await fsp.copyFile(source, stagedPath)
      // Rust 只接受 cwd(EAA_DATA_DIR) 下的相对路径，且 --dry-run 永不写台账。
      const data = await runLab<LabImportPreview>([
        'import',
        '--file',
        path.relative(dataDir, stagedPath),
        '--dry-run',
      ])
      return { success: true, data }
    } finally {
      await fsp.rm(stagedPath, { force: true }).catch(() => {})
    }
  })

  handleIpc(
    IPC.IPC_LAB_IMPORT_APPLY,
    async (_event: IpcMainInvokeEvent, params: LabImportApplyParams) => {
      const input = requireObject(params, 'params')
      requireConfirmed(input.confirmed)
      const plan = validatePlan(input.plan)
      const data = await runLab<LabImportApplyResult>(['apply', '--plan', JSON.stringify(plan)])
      return { success: true, data }
    },
  )

  console.log('[IPC] Lab handlers registered')
}
