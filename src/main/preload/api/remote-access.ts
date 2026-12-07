// =============================================================
// Preload API — 远程访问的事件订阅(调用域见 renderer/lib/remote-api.ts)
// =============================================================

import type { RemoteAccessEventsAPI } from '@shared/api/remote-access-events'
import * as IPC from '@shared/ipc-channels'
import { subscribe } from './subscribe'

export const remoteAccessEventsApi: RemoteAccessEventsAPI = {
  onShowPanel: (callback) => subscribe(IPC.IPC_REMOTE_ACCESS_SHOW_PANEL, callback),
}
