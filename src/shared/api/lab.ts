// =============================================================
// eaa-lab API — 宿主与 WebUI 共用的实验室台账契约
// =============================================================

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
  changes: unknown[]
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

export interface LabInitResult {
  status: 'initialized'
  path: string
  revision: number
}

export interface LabResult<T> {
  success: boolean
  data?: T
  error?: string
}

export interface LabAPI {
  init: (confirmed: true) => Promise<LabResult<LabInitResult>>
  get: (params?: LabGetParams) => Promise<LabResult<LabData>>
  upsertItem: (params: LabUpsertItemParams) => Promise<LabResult<LabMutationResult>>
  itemDelete: (params: LabDeleteItemParams) => Promise<LabResult<LabMutationResult>>
  checkExperiment: (experimentId: string) => Promise<LabResult<LabExperimentCheck>>
  importPreview: (filePath: string) => Promise<LabResult<LabImportPreview>>
  importApply: (params: LabImportApplyParams) => Promise<LabResult<LabImportApplyResult>>
}
