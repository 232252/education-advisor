// 远程访问 IPC 仅存在 renderer 适配层;wire 常量以 shared 为单一来源。
import {
  IPC_REMOTE_ACCESS_KEY_CREATE,
  IPC_REMOTE_ACCESS_KEY_REVOKE,
  IPC_REMOTE_ACCESS_KEY_SHOW,
  IPC_REMOTE_ACCESS_LOGIN,
  IPC_REMOTE_ACCESS_LOGOUT,
  IPC_REMOTE_ACCESS_PAIR,
  IPC_REMOTE_ACCESS_REVOKE,
  IPC_REMOTE_ACCESS_START,
  IPC_REMOTE_ACCESS_STATUS,
  IPC_REMOTE_ACCESS_STOP,
} from '@shared/ipc-channels'
import { ipcInvoke } from '@shared/ipc-runtime'
import type { RemoteAccessKeyPayload, RemoteAccessStatus } from '@shared/remote-protocol'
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
  /** 生成访问钥匙(已有则不换;要换先作废) */
  keyCreate(): Promise<RemoteAccessStatus>
  /** 访问钥匙的二维码内容;没生成、或还没拿到 Agent 签好的载荷时为 null */
  keyShow(): Promise<RemoteAccessKeyPayload | null>
  keyRevoke(): Promise<RemoteAccessStatus>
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
    keyCreate: () => ipcInvoke(IPC_REMOTE_ACCESS_KEY_CREATE),
    keyShow: () => ipcInvoke(IPC_REMOTE_ACCESS_KEY_SHOW),
    keyRevoke: () => ipcInvoke(IPC_REMOTE_ACCESS_KEY_REVOKE),
  }
}

/** preload 的 createWindowApi 未聚合新域,在 renderer 边界补齐,不改主进程。 */
export function withRemoteAccessApi(api: WindowAPI): WindowAPI {
  return { ...api, remoteAccess: createRemoteAccessApi() }
}
