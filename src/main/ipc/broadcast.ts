// =============================================================
// 主→客户端事件扇出 — 只走已认证 Host WebSocket
// sendToRenderer 保留旧函数名/参数以兼容调用点，不再直接发送 Electron IPC。
// =============================================================

import type { BrowserWindow } from 'electron'
import { getCurrentHostCallContext } from './handle'

type FanoutListener = (channel: string, payload: unknown) => void

const webUiListeners = new Set<FanoutListener>()

export function addWebUiFanoutListener(listener: FanoutListener): () => void {
  webUiListeners.add(listener)
  return () => {
    webUiListeners.delete(listener)
  }
}

export function fanoutWebUi(channel: string, payload: unknown): void {
  for (const listener of webUiListeners) {
    try {
      listener(channel, payload)
    } catch {
      /* 单个 WS 客户端异常不影响其余 */
    }
  }
}

const SCOPE_KEYS = ['sessionId', 'runId', 'taskId', 'agentId'] as const

/**
 * 带范围键的事件(sessionId / runId / taskId / agentId)在谁的调用里发出，就补上谁的连接身份。
 * 网关按范围键判归属，而 runId 从不登记(运行开始时才生成) —— 不点名的话对话的状态事件被当成「归属不明」，
 * 发起运行的连接收不到(#69 起，beta.24–29)。
 * - 不带范围键的全局事件照旧发给所有连接，不补；
 * - 自己带了 clientId 的(状态事件)不覆盖；
 * - 不在任何连接的调用里发出(定时任务、启动阶段)时没有身份可补，原样。
 * 补的时候另抄一份，不动调用方手里的对象。
 */
function attributeToCaller(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload
  const row = payload as Record<string, unknown>
  if (typeof row.clientId === 'string' && row.clientId) return payload
  if (!SCOPE_KEYS.some((key) => typeof row[key] === 'string' && row[key])) return payload
  const clientId = getCurrentHostCallContext()?.clientId
  if (!clientId) return payload
  return { ...payload, clientId }
}

/** 业务事件只走 Host WebSocket 扇出；win 参数仅保留兼容旧调用签名。 */
export function sendToRenderer(
  _win: BrowserWindow | undefined | null,
  channel: string,
  payload: unknown,
): void {
  fanoutWebUi(channel, attributeToCaller(payload))
}
