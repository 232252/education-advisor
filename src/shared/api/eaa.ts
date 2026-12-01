// =============================================================
// IPC API 类型 — EAA 域 (window.api.eaa)
// 单一来源: preload 实现按此接口注解,契约由编译期强制
// =============================================================

import type {
  AddEventParams,
  EAACodesData,
  EAADoctorData,
  EAAHistoryData,
  EAAInfoData,
  EAARangeData,
  EAARankItem,
  EAARankingData,
  EAAResult,
  EAASearchData,
  EAAStatsData,
  EAAStudentList,
  EAAStudentScore,
  EAASummaryData,
  EAATagDetailData,
  EAATagListData,
  EAAValidateData,
  SetStudentMetaParams,
} from '@shared/types'
import type { WebDownloadInfo } from './sys'

export interface EaaAPI {
  info: () => Promise<EAAResult<EAAInfoData>>
  score: (name: string) => Promise<EAAResult<EAAStudentScore>>
  ranking: (n?: number) => Promise<EAAResult<EAARankingData>>
  replay: () => Promise<EAAResult<{ ranking: EAARankItem[] }>>
  addEvent: (params: AddEventParams) => Promise<EAAResult<string>>
  revertEvent: (eventId: string, reason: string) => Promise<EAAResult<string>>
  history: (name: string) => Promise<EAAResult<EAAHistoryData>>
  search: (query: string, limit?: number) => Promise<EAAResult<EAASearchData>>
  range: (start: string, end: string, limit?: number) => Promise<EAAResult<EAARangeData>>
  tag: (tag?: string) => Promise<EAAResult<EAATagListData | EAATagDetailData>>
  stats: () => Promise<EAAResult<EAAStatsData>>
  validate: () => Promise<EAAResult<EAAValidateData>>
  /** WebUI outputFile 可传 saveAs 返回的 download:<ticket> */
  export: (
    format: string,
    outputFile?: string,
  ) => Promise<EAAResult<string> & { download?: WebDownloadInfo }>
  listStudents: () => Promise<EAAResult<EAAStudentList>>
  addStudent: (name: string) => Promise<EAAResult<string>>
  deleteStudent: (name: string, reason?: string) => Promise<EAAResult<string>>
  setStudentMeta: (params: SetStudentMetaParams) => Promise<EAAResult<string>>
  import: (filePath: string) => Promise<EAAResult<string>>
  codes: () => Promise<EAAResult<EAACodesData>>
  doctor: () => Promise<EAAResult<EAADoctorData>>
  summary: (since?: string, until?: string) => Promise<EAAResult<EAASummaryData>>
  dashboard: (outputDir?: string) => Promise<EAAResult<string> & { download?: WebDownloadInfo }>
  exportFormats: () => Promise<string[]>
  invalidateCache: () => Promise<{ success: boolean }>
}
