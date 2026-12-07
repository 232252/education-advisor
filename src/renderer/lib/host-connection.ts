// =============================================================
// 与电脑（Host）的连接状态 — web-bridge 负责通报，界面上的横幅据此显示
// 只在浏览器 WebUI / 远程访问里出现；Electron 里不走 WebSocket，没有这个事件。
// =============================================================

export type HostConnectionState = 'online' | 'reconnecting'

/** window 事件名，detail: { state: HostConnectionState } */
export const HOST_CONNECTION_EVENT = 'ea:host-connection'

export function announceHostConnection(
  state: HostConnectionState,
  target: Pick<Window, 'dispatchEvent'> = window,
): void {
  target.dispatchEvent(new CustomEvent(HOST_CONNECTION_EVENT, { detail: { state } }))
}
