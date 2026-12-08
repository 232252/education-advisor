// =============================================================
// eaa-lab API — 宿主与 WebUI 共用的实验室台账契约
// (实验申请的类型见 ./lab-applications)
// =============================================================

import type { RemoteApplyPayload } from '@shared/remote-protocol'
import type {
  LabApplication,
  LabApplicationDecideParams,
  LabApplicationDeleteParams,
  LabApplicationsChangedEvent,
} from './lab-applications'

export interface LabBuilding {
  id: string
  name: string
  floors: string[]
}

export interface LabFloor {
  id: string
  buildingId: string
  name: string
  order: number
}

export interface LabRoom {
  id: string
  floorId: string
  name: string
  width: number
  depth: number
  unitIds: string[]
  experimentIds: string[]
  sourceIds: string[]
}

export interface LabItem {
  id: string
  name: string
  spec: string
  quantity: number
  unit: string
  status: string
  note: string
  standardRefs: string[]
}

export interface LabLayer {
  id: string
  name: string
  order: number
  items: LabItem[]
}

export interface LabUnit {
  id: string
  roomId: string
  code: string
  name: string
  category: string
  kind: string
  x: number
  y: number
  width: number
  depth: number
  height: number
  layers: LabLayer[]
  missingFields: string[]
  sourceId?: string | null
  confidence?: number | null
  status: string
}

export interface LabExperimentNeed {
  name: string
  spec?: string
  quantity: number
}

export interface LabExperiment {
  id: string
  name: string
  tag: string
  needs: LabExperimentNeed[]
}

export interface LabSource {
  id: string
  file: string
  rows: unknown[]
  state: string
  time: string
  parser: string
}

export interface LabStandardRef {
  id: string
  kind: string
  source: string
  version: string
  locator: string
}

/**
 * 变更记录元信息。
 *
 * 台账里的每条 change 还带 `before`/`after` 两份**完整台账快照**（撤销与导出才需要）。
 * 宿主在 `lab:get` 返回前会裁掉快照，只留本结构；需要完整快照请用 `lab:export`。
 */
export interface LabChangeSummary {
  id: string
  kind: string
  operator: string
  timestamp: string
  baseRevision: number
  resultRevision: number
  /** 指向撤销它的那条 undo 记录；未撤销为 null */
  undoneBy: string | null
}

export interface LabData {
  schemaVersion: number
  revision: number
  buildings: LabBuilding[]
  floors: LabFloor[]
  rooms: LabRoom[]
  units: LabUnit[]
  experiments: LabExperiment[]
  sources: LabSource[]
  standardRefs: LabStandardRef[]
  /** 仅元信息：宿主已裁掉 before/after 快照（见 LabChangeSummary） */
  changes: LabChangeSummary[]
}

export interface LabGetParams {
  kind?: 'all' | 'unit' | 'item'
  id?: string
  forceRefresh?: boolean
}

export interface LabUpsertItemParams {
  unitId: string
  item: LabItem
  /** 必须由用户在表单中点击提交；自动保存/预填不得置 true。 */
  confirmed: true
}

export interface LabDeleteItemParams {
  unitId: string
  itemId: string
  /** 必须由用户在二次确认框中点击确认。 */
  confirmed: true
}

export interface LabImportPreview {
  status: string
  plan: LabImportPlan
  message?: string
}

export interface LabImportPlan {
  planId: string
  baseRevision: number
  operations: Array<{ op: string; entity: string; id: string }>
  data: LabData
}

export interface LabImportApplyParams {
  plan: LabImportPlan
  /** 必须由用户点击“应用导入”按钮。 */
  confirmed: true
}

export interface LabRequirement {
  name: string
  spec: string
  required: number
  available: number
  missing: number
  unit: string
  mixedUnits: boolean
  itemIds: string[]
}

export interface LabExperimentCheck {
  status: 'checked'
  experimentId: string
  requirements: LabRequirement[]
  shortages: LabRequirement[]
  ready: boolean
}

export interface LabMutationResult {
  status: 'changed'
  changeId: string
  revision: number
  unitId?: string
  itemId?: string
  item?: LabItem
}

export interface LabImportApplyResult {
  status: 'applied'
  changeId: string
  revision: number
  operations: number
}

/**
 * lab:* 失败信封上机器可读的原因。
 *
 * - `ledger_missing`:台账文件还没创建(从没初始化过)。第一次进实验室页都会经过这里,
 *   不是故障——页面按空状态引导初始化,不显示报错条。
 */
export type LabErrorCode = 'ledger_missing'

export type LabInitResult =
  | {
      status: 'initialized'
      path: string
      revision: number
    }
  | {
      /** 台账早已存在(别的窗口或手机刚初始化过、页面还停在旧状态):什么都没改,按成功处理 */
      status: 'existing'
      revision: number
    }

export interface LabChangesParams {
  /** 返回条数上限；缺省 50（Rust 侧默认） */
  limit?: number
}

export interface LabChangesResult {
  status: 'listed'
  revision: number
  /** 台账里的变更总数（不受 limit 影响） */
  total: number
  /** 时间倒序：最新在前 */
  changes: LabChangeSummary[]
}

export interface LabUndoParams {
  changeId: string
  /** 必须由用户在二次确认框中点击确认。 */
  confirmed: true
}

export interface LabUndoResult {
  status: 'undone'
  /** 本次 undo 自身产生的新变更 id */
  changeId: string
  /** 被撤销的那条变更 id */
  undoneChangeId: string
  revision: number
}

export interface LabExportParams {
  /**
   * 桌面：用户通过保存对话框选定的绝对路径。
   * WebUI：`saveAs()` 返回的受控下载引用（`download:<ticket>`）。
   */
  targetPath: string
  /** 必须由用户点击“导出”按钮。 */
  confirmed: true
}

export interface LabExportResult {
  status: 'exported'
  path: string
  revision: number
  /** WebUI 受控下载票据；桌面为 undefined */
  download?: unknown
}

export interface LabResult<T> {
  success: boolean
  data?: T
  error?: string
  /** 仅失败时带上;渲染层按它分流,不比对报错文本 */
  code?: LabErrorCode
}

export interface LabAPI {
  init: (confirmed: true) => Promise<LabResult<LabInitResult>>
  get: (params?: LabGetParams) => Promise<LabResult<LabData>>
  upsertItem: (params: LabUpsertItemParams) => Promise<LabResult<LabMutationResult>>
  itemDelete: (params: LabDeleteItemParams) => Promise<LabResult<LabMutationResult>>
  checkExperiment: (experimentId: string) => Promise<LabResult<LabExperimentCheck>>
  importPreview: (filePath: string) => Promise<LabResult<LabImportPreview>>
  importApply: (params: LabImportApplyParams) => Promise<LabResult<LabImportApplyResult>>
  changes: (params?: LabChangesParams) => Promise<LabResult<LabChangesResult>>
  undo: (params: LabUndoParams) => Promise<LabResult<LabUndoResult>>
  exportLedger: (params: LabExportParams) => Promise<LabResult<LabExportResult>>
  /** 实验申请:全部申请,新的在前(实验室关闭时拒绝) */
  applications: () => Promise<LabResult<LabApplication[]>>
  applicationDecide: (params: LabApplicationDecideParams) => Promise<LabResult<LabApplication>>
  applicationDelete: (params: LabApplicationDeleteParams) => Promise<LabResult<{ id: string }>>
  /** 让中继签发实验申请一次性链接(10 分钟内、成功提交一次即作废)。仅桌面端。 */
  applyShare: () => Promise<LabResult<RemoteApplyPayload>>
  /** 申请有新提交 / 审批 / 删除时推送;桌面、局域网与手机上的教师端都会收到 */
  onApplicationsChanged: (callback: (event: LabApplicationsChangedEvent) => void) => () => void
}
