// =============================================================
// 教师点击确认 — 主进程把等待中的工具调用接到当前窗口
// =============================================================

import type { TeacherConfirmKind, TeacherConfirmRequest } from '@shared/api/teacher-confirm'
import * as IPC from '@shared/ipc-channels'
import type { BrowserWindow } from 'electron'
import {
  listDelegations,
  resolveTeacherConfirm,
  revokeDelegations,
  setTeacherConfirmSender,
} from '../services/teacher-confirm'
import { sendToRenderer } from './broadcast'
import { getCurrentHostCallContext, handleIpc } from './handle'

/** 会话号只用来拼委托登记的键,给个上限就够了 */
const MAX_SESSION_ID_LENGTH = 200

function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_SESSION_ID_LENGTH
}

export function registerTeacherConfirmHandlers(win: BrowserWindow): void {
  setTeacherConfirmSender((req: TeacherConfirmRequest) => {
    if (!win || win.isDestroyed()) {
      throw new Error('教师确认窗口不可用，操作已取消')
    }
    sendToRenderer(win, IPC.IPC_TEACHER_CONFIRM_REQUEST, req)
  })

  handleIpc(
    IPC.IPC_TEACHER_CONFIRM_RESPOND,
    async (_e, id: unknown, accepted: unknown, delegate: unknown) => {
      if (typeof id !== 'string' || id.length === 0) {
        throw new Error('missing confirm id')
      }
      const ok = resolveTeacherConfirm(id, accepted === true, delegate === true)
      return { success: true, data: ok }
    },
  )

  // 列出与收回:连接身份号取自宿主调用上下文(网关从连接上定的),不从参数取——
  // 别的设备拿同一个会话号列不出、也收不回人家对话里的委托。
  handleIpc(
    IPC.IPC_TEACHER_CONFIRM_LIST_DELEGATIONS,
    async (_e, sessionId: unknown) => {
      if (!isSessionId(sessionId)) {
        return { success: false, error: 'sessionId required', kinds: [] }
      }
      const kinds = listDelegations({
        clientId: getCurrentHostCallContext()?.clientId,
        sessionId,
      })
      return { success: true, kinds }
    },
    { onError: (msg) => ({ success: false, error: msg, kinds: [] }) },
  )

  handleIpc(
    IPC.IPC_TEACHER_CONFIRM_REVOKE,
    async (_e, sessionId: unknown, kind: unknown) => {
      if (!isSessionId(sessionId)) {
        return { success: false, error: 'sessionId required' }
      }
      const revoked = revokeDelegations(
        { clientId: getCurrentHostCallContext()?.clientId, sessionId },
        typeof kind === 'string' && kind ? (kind as TeacherConfirmKind) : undefined,
      )
      return { success: true, data: revoked }
    },
    { onError: (msg) => ({ success: false, error: msg }) },
  )
}
