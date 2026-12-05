// 远程访问 IPC 仅存在 renderer 适配层;wire 常量以 shared 为单一来源。
import {
  IPC_REMOTE_ACCESS_LOGIN,
  IPC_REMOTE_ACCESS_LOGOUT,
  IPC_REMOTE_ACCESS_PAIR,
  IPC_REMOTE_ACCESS_REVOKE,
  IPC_REMOTE_ACCESS_START,
  IPC_REMOTE_ACCESS_STATUS,
  IPC_REMOTE_ACCESS_STOP,
} from '@shared/ipc-channels'
import { ipcInvoke } from '@shared/ipc-runtime'
import type { RemoteAccessStatus } from '@shared/remote-protocol'
import type { WindowAPI } from './window-api'

export interface RemoteAccessAPI {
  status(): Promise<RemoteAccessStatus>
  start(): Promise<RemoteAccessStatus>
  stop(): Promise<RemoteAccessStatus>
  pair(): Promise<RemoteAccessStatus>
  revoke(): Promise<RemoteAccessStatus>
  /** 登录中继账号:先向中继验证再保存;密码不经设置落盘,只进 keystore。 */
  login(username: string, password: string): Promise<RemoteAccessStatus>
  logout(): Promise<RemoteAccessStatus>
}

export function createRemoteAccessApi(): RemoteAccessAPI {
  return {
    status: () => ipcInvoke(IPC_REMOTE_ACCESS_STATUS),
    start: () => ipcInvoke(IPC_REMOTE_ACCESS_START),
    stop: () => ipcInvoke(IPC_REMOTE_ACCESS_STOP),
    pair: () => ipcInvoke(IPC_REMOTE_ACCESS_PAIR),
    revoke: () => ipcInvoke(IPC_REMOTE_ACCESS_REVOKE),
    login: (username, password) => ipcInvoke(IPC_REMOTE_ACCESS_LOGIN, username, password),
    logout: () => ipcInvoke(IPC_REMOTE_ACCESS_LOGOUT),
  }
}

/** preload 的 createWindowApi 未聚合新域,在 renderer 边界补齐,不改主进程。 */
export function withRemoteAccessApi(api: WindowAPI): WindowAPI {
  return { ...api, remoteAccess: createRemoteAccessApi() }
}
