// =============================================================
// lab-applications API — 实验申请(申请人经一次性链接提交,教师审批)
// 宿主与 WebUI 共用的契约。申请由主进程持有,存在台账目录旁的
// applications.json 里,**不写台账 lab.json**(ADR 0011:台账只由 Rust 写)。
// =============================================================

export type LabApplicationStatus = 'pending' | 'approved' | 'rejected'

/** 各字段的长度上限;与中继申请页 apply.js 的裁剪口径一致。 */
export const LAB_APPLICATION_LIMITS = {
  applicantName: 40,
  contact: 60,
  useTime: 20,
  className: 40,
  extraExperimentLine: 80,
  extraExperiments: 10,
  experimentIds: 50,
  notes: 300,
  decideNote: 200,
} as const

export interface LabApplication {
  id: string
  applicantName: string
  contact: string
  useTime: string
  className: string
  /** 台账里的实验 id(提交时仍在目录里的那些) */
  experimentIds: string[]
  /** 提交时的实验名称快照:台账后来改名或删除,这条申请照样看得懂 */
  experimentNames: string[]
  /** 目录里没有、申请人自己填的实验 */
  extraExperiments: string[]
  notes: string
  status: LabApplicationStatus
  /** ISO 8601 */
  createdAt: string
  decidedAt: string | null
  /** 审批时留给自己的备注(不回传给申请人) */
  decideNote: string
}

/** 申请页能看到的实验目录:只有 id / 名称 / 标签,不含器材需求、房间与柜体信息。 */
export interface LabApplyCatalogEntry {
  id: string
  name: string
  tag: string
}

export interface LabApplicationDecideParams {
  id: string
  decision: 'approved' | 'rejected'
  note?: string
  /** 必须由教师点击「通过」/「退回」按钮。 */
  confirmed: true
}

export interface LabApplicationDeleteParams {
  id: string
  /** 必须由教师在二次确认框里点击确认。 */
  confirmed: true
}

/** lab:applications:changed 事件载荷:只报「什么变了」,列表由订阅方自己拉。 */
export interface LabApplicationsChangedEvent {
  reason: 'submitted' | 'decided' | 'deleted'
  id: string
}
