// =============================================================
// 教师确认的委托在渲染层的变化通知（ADR 0023）
// 教师在确认框上点了「这次剩下的也交给你」、或者对话页收回了委托之后各广播一次，
// 对话页据此重新列出本对话的委托——登记在主进程，界面只负责显示与点按钮。
// =============================================================

/** window 事件名：本连接的委托可能变了 */
export const TEACHER_CONFIRM_CHANGED = 'ea:teacher-confirm-changed'

export function notifyTeacherConfirmChanged(): void {
  window.dispatchEvent(new Event(TEACHER_CONFIRM_CHANGED))
}
