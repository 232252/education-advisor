// =============================================================
// 主→客户端事件扇出 — 只走已认证 Host WebSocket
// sendToRenderer 保留旧函数名/参数以兼容调用点，不再直接发送 Electron IPC。
// =============================================================

import type { BrowserWindow } from 'electron'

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

/** 业务事件只走 Host WebSocket 扇出；win 参数仅保留兼容旧调用签名。 */
export function sendToRenderer(
  _win: BrowserWindow | undefined | null,
  channel: string,
  payload: unknown,
): void {
  fanoutWebUi(channel, payload)
}
