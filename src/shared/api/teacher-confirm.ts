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

export interface TeacherConfirmRequest {
  id: string
  kind: TeacherConfirmKind
  detail?: string
  /** Host 调用上下文，用于把确认请求绑定到发起连接/运行。 */
  clientId?: string
  sessionId?: string
  runId?: string
}

export interface TeacherConfirmAPI {
  /** 教师点了确认或取消 */
  respond: (id: string, accepted: boolean) => Promise<{ success: boolean; data?: boolean }>
  /** 订阅主进程弹出的确认请求，返回退订函数 */
  onRequest: (callback: (req: TeacherConfirmRequest) => void) => () => void
}
