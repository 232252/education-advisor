// =============================================================
// eaa-lab IPC — Rust CLI 是唯一写入者
// 所有写通道要求 confirmed === true，且只能由 UI 提交按钮传入。
// =============================================================

import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type {
  LabChangeSummary,
  LabChangesParams,
  LabChangesResult,
  LabData,
  LabDeleteItemParams,
  LabExperimentCheck,
  LabExportParams,
  LabExportResult,
  LabGetParams,
  LabImportApplyParams,
  LabImportApplyResult,
  LabImportPlan,
  LabImportPreview,
  LabInitResult,
  LabItem,
  LabMutationResult,
  LabResult,
  LabUndoParams,
  LabUndoResult,
  LabUpsertItemParams,
} from '@shared/api/lab'
import * as IPC from '@shared/ipc-channels'
import type { IpcMainInvokeEvent } from 'electron'
import { eaaBridge, getErrorMessage } from '../services/eaa-bridge'
import { requireLabEnabled } from '../services/lab/lab-switch'
import { getDownloadService, isDownloadReference } from '../services/webui/downloads'
import { isOpaqueFileId, resolveUploadedFile } from '../services/webui/file-plane'
import { errText } from '../utils/err-text'
import { validatePathSafety } from '../utils/sanitize'
import { getWebUploadsDir, handleIpc, isWebUiInvokeEvent } from './handle'

/**
 * 导入体量上限。
 *
 * 与 WebUI 上传上限（`MAX_UPLOAD_BYTES` = 200MB）同口径：导出的台账含整条 changes 链的
 * before/after 快照，体积 = 2 × 变更次数 × 台账体积。原先 20MB 的上限会让「导出 → 再导入」
 * 在历史稍长时直接断裂（导出成功、导入被拒）。
 */
const MAX_IMPORT_BYTES = 200 * 1024 * 1024
/** `lab changes` 的条数上限：与 Rust 侧 DEFAULT_CHANGES_LIMIT 对齐 */
const MAX_CHANGES_LIMIT = 500
/** 导出目标路径长度上限（与 privacy 导出同口径） */
const MAX_EXPORT_PATH_CHARS = 1024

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
  // 总开关在主进程强制:局域网 / 远程面调 lab:* 也走这里,不能只靠渲染层藏入口。
  requireLabEnabled()
  const result = await eaaBridge.execute<T>({
    command: 'lab',
    args,
    timeout: 30_000,
    forceRefresh,
  })
  if (!result.success) throw new Error(getErrorMessage(result, 'lab command failed'))
  return result.data as T
}

/**
 * 台账文件是否已经创建。
 *
 * `lab get` 失败后用它区分「从没初始化过」和真故障(文件损坏、版本不符):前者是第一次进
 * 实验室页的正常状态,后者才该报红。看文件而不看 CLI 的报错文案——Rust 侧没有错误码。
 * 路径与 Rust `lab_path()` 一致(core/eaa-cli/src/lab.rs)。
 */
async function ledgerExists(): Promise<boolean> {
  try {
    await fsp.stat(path.join(eaaBridge.getDataDir(), 'lab', 'lab.json'))
    return true
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw cause
  }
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
  if (stat.size > MAX_IMPORT_BYTES) {
    throw new Error(`JSON import file must be at most ${MAX_IMPORT_BYTES / 1024 / 1024} MB`)
  }
  return realSource
}

/**
 * 把一条带 before/after 全量快照的 change 收成元信息。
 *
 * 不裁剪的话 `lab get` 的返回体 = 2 × 变更次数 × 完整台账体积，随使用历史线性
 * 膨胀，而渲染层只需要 id/kind/operator/时间/版本区间/是否已撤销。
 */
function toChangeSummary(value: unknown): LabChangeSummary {
  const row = requireObject(value, 'change')
  return {
    id: typeof row.id === 'string' ? row.id : '',
    kind: typeof row.kind === 'string' ? row.kind : '',
    operator: typeof row.operator === 'string' ? row.operator : '',
    timestamp: typeof row.timestamp === 'string' ? row.timestamp : '',
    baseRevision: typeof row.baseRevision === 'number' ? row.baseRevision : 0,
    resultRevision: typeof row.resultRevision === 'number' ? row.resultRevision : 0,
    undoneBy: typeof row.undoneBy === 'string' ? row.undoneBy : null,
  }
}

function trimChanges(data: LabData): LabData {
  return {
    ...data,
    changes: Array.isArray(data.changes) ? data.changes.map(toChangeSummary) : [],
  }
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
    // CLI 的 lab init 只创建、绝不覆盖:别的窗口或手机刚初始化过(或页面还停在旧状态)时,
    // 它会报「已存在」退出。对页面来说初始化要的是「确保已初始化」——台账读得出来就算成功,
    // 读不出来(损坏、权限等)才把失败原样交回去。
    try {
      return { success: true, data: await runLab<LabInitResult>(['init']) }
    } catch (cause) {
      // 强制绕过读缓存:缓存的旧结果说明不了「现在读得出来」
      const existing = await runLab<LabData>(['get'], true).catch(() => null)
      if (!existing) throw cause
      const data: LabInitResult = { status: 'existing', revision: existing.revision }
      return { success: true, data }
    }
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
    let data: LabData
    try {
      data = await runLab<LabData>(args, query.forceRefresh === true)
    } catch (cause) {
      // 从没初始化过不是故障(第一次进实验室页都会经过这里):带上 code 交给页面引导初始化。
      // 读不出来但文件还在的(损坏、版本不符)照常抛出,由 handleIpc 记日志并返回失败信封。
      if (!(await ledgerExists())) {
        const missing: LabResult<never> = {
          success: false,
          error: errText(cause),
          code: 'ledger_missing',
        }
        return missing
      }
      throw cause
    }
    // 全量读取才带整条 changes 链；裁掉快照后再交给渲染层。
    return { success: true, data: kind === 'all' ? trimChanges(data) : data }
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
    // 总开关先于一切落盘动作:实验室关着时不在 lab-imports/ 里留暂存文件
    requireLabEnabled()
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

  handleIpc(IPC.IPC_LAB_CHANGES, async (_event: IpcMainInvokeEvent, params?: LabChangesParams) => {
    const query = params === undefined ? {} : requireObject(params, 'params')
    if (query.limit !== undefined) {
      if (!Number.isSafeInteger(query.limit) || (query.limit as number) < 1) {
        throw new Error('params.limit must be a positive integer')
      }
      if ((query.limit as number) > MAX_CHANGES_LIMIT) {
        throw new Error(`params.limit must be at most ${MAX_CHANGES_LIMIT}`)
      }
    }
    const args = ['changes']
    if (query.limit !== undefined) args.push('--limit', String(query.limit))
    const data = await runLab<LabChangesResult>(args, true)
    return { success: true, data }
  })

  handleIpc(IPC.IPC_LAB_UNDO, async (_event: IpcMainInvokeEvent, params: LabUndoParams) => {
    const input = requireObject(params, 'params')
    requireConfirmed(input.confirmed)
    const changeId = validateId(input.changeId, 'changeId')
    // Rust 只允许撤销「最近一次未撤销」的变更，且拒绝撤销 undo 记录本身；
    // 语义由 Rust 判定，这里只透传错误，不做第二套判断。
    const data = await runLab<LabUndoResult>([
      'undo',
      '--change-id',
      changeId,
      '--operator',
      'teacher',
    ])
    return { success: true, data }
  })

  handleIpc(IPC.IPC_LAB_EXPORT, async (event: IpcMainInvokeEvent, params: LabExportParams) => {
    // 总开关先于一切落盘动作:实验室关着时不在 lab-exports/ 里留暂存目录
    requireLabEnabled()
    const input = requireObject(params, 'params')
    requireConfirmed(input.confirmed)
    const target = requiredString(input.targetPath, 'targetPath')

    // Rust `lab export --file` 只接受 EAA_DATA_DIR 下的相对路径（绝对路径与 `..` 都被拒），
    // 所以先在 dataDir 里暂存一份，再复制到调用方要的位置。
    const dataDir = eaaBridge.getDataDir()
    const exportDir = path.join(dataDir, 'lab-exports')
    const stagedPath = path.join(exportDir, `${randomUUID()}.json`)
    await fsp.mkdir(exportDir, { recursive: true })

    let destination: string
    let downloadReference = ''
    let ownerClientId = ''
    if (isWebUiInvokeEvent(event)) {
      // WebUI 不能弹主机对话框：saveAs() 已建好 pending ticket，这里写进它的隔离目录。
      if (!isDownloadReference(target)) {
        throw new Error('WebUI export requires a controlled download reference')
      }
      ownerClientId = (event as IpcMainInvokeEvent & { clientId?: string }).clientId ?? ''
      if (!ownerClientId) throw new Error('WebUI export requires a client owner')
      downloadReference = target
      // 台账是敏感数据：save-dialog 建 ticket 时 autoReady 默认 true，文件一落盘就能被
      // 任意 GET 消费，绕过 finalize。这里先锁成「必须 finalize」，与 privacy 导出一致。
      getDownloadService().requireFinalize(target, ownerClientId)
      destination = getDownloadService().resolveDestination(target, ownerClientId)
    } else {
      if (!path.isAbsolute(target)) throw new Error('targetPath must be an absolute path')
      if (target.length > MAX_EXPORT_PATH_CHARS) {
        throw new Error(`targetPath too long (max ${MAX_EXPORT_PATH_CHARS} chars)`)
      }
      // dialog 选出的规范化绝对路径：只拒独立 `..` 段与 NUL，允许 a..b.json 这类文件名。
      const pathError = validatePathSafety(target, {
        field: 'targetPath',
        segmentTraversal: true,
      })
      if (pathError) throw new Error(pathError)
      destination = target
    }

    try {
      const exported = await runLab<{ path: string; revision: number }>([
        'export',
        '--file',
        path.relative(dataDir, stagedPath),
      ])
      // 导出体含整条 changes 链的快照：超过导入上限就产出一个无法再导入的文件，
      // 与其静默产出坏备份，不如在这里失败并说明原因。
      const stagedStat = await fsp.stat(stagedPath)
      if (stagedStat.size > MAX_IMPORT_BYTES) {
        throw new Error(
          `导出的台账为 ${Math.ceil(stagedStat.size / 1024 / 1024)} MB，超过导入上限 ${MAX_IMPORT_BYTES / 1024 / 1024} MB，无法再导入`,
        )
      }
      await fsp.mkdir(path.dirname(destination), { recursive: true })
      await fsp.copyFile(stagedPath, destination)
      const data: LabExportResult = {
        status: 'exported',
        path: destination,
        revision: exported.revision,
      }
      if (downloadReference) {
        data.download = await getDownloadService().finalize(downloadReference, ownerClientId)
      }
      return { success: true, data }
    } catch (cause) {
      if (downloadReference) getDownloadService().cancel(downloadReference, ownerClientId)
      throw cause
    } finally {
      await fsp.rm(stagedPath, { force: true }).catch(() => {})
    }
  })

  console.log('[IPC] Lab handlers registered')
}
