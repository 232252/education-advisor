// =============================================================
// 教师点击确认 API — 对话工具暂停时渲染进程弹出 ConfirmDialog
// =============================================================

export type TeacherConfirmKind =
  | 'extreme-grading'
  | 'delete-exam'
  | 'lab-write'
  /** 对话工具修改应用设置（只认白名单里的键） */
  | 'settings-write'
  /** 对话工具操作远程访问（开启、关闭、断开、配对、访问钥匙） */
  | 'remote-control'
  /** 对话工具对批改任务做不能撤销的操作（删除任务、改量规使已批结果作废） */
  | 'grading-write'

/**
 * 可以委托给对话的三类（ADR 0023）：教师在确认框上点「同意，这次剩下的也交给你」之后，
 * 同一连接的同一对话里同类的确认不再弹。删除类与极致 AI 模式的费用确认永远确认。
 * 哪些类型能委托只由主进程按这一份清单判；渲染层不另判——出不出第三个按钮看请求上的 canDelegate，
 * 列出 / 收回的类型也都是这份清单里的。
 */
export const DELEGABLE_CONFIRM_KINDS = [
  'lab-write',
  'settings-write',
  'remote-control',
] as const satisfies readonly TeacherConfirmKind[]

export type DelegableConfirmKind = (typeof DELEGABLE_CONFIRM_KINDS)[number]

export interface TeacherConfirmRequest {
  id: string
  kind: TeacherConfirmKind
  detail?: string
  /** Host 调用上下文，用于把确认请求绑定到发起连接/运行。 */
  clientId?: string
  sessionId?: string
  runId?: string
  /** 这次确认能不能委托给对话：能委托时确认框上才有「这次剩下的也交给你」。 */
  canDelegate?: boolean
}

export interface TeacherConfirmAPI {
  /**
   * 教师点了确认或取消。delegate=true 是同时点了「这次剩下的也交给你」——
   * 只有请求上 canDelegate 为 true 时主进程才登记。
   */
  respond: (
    id: string,
    accepted: boolean,
    delegate?: boolean,
  ) => Promise<{ success: boolean; data?: boolean }>
  /** 订阅主进程弹出的确认请求，返回退订函数 */
  onRequest: (callback: (req: TeacherConfirmRequest) => void) => () => void
  /** 这个连接在这个对话里已经交给 AI 的确认类型 */
  listDelegations: (
    sessionId: string,
  ) => Promise<{ success: boolean; kinds: DelegableConfirmKind[]; error?: string }>
  /** 收回这个连接在这个对话里的委托；不带类型就全部收回。data 是收回了几条。 */
  revokeDelegation: (
    sessionId: string,
    kind?: DelegableConfirmKind,
  ) => Promise<{ success: boolean; data?: number; error?: string }>
}
