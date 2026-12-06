import * as IPC from '@shared/ipc-channels'
import { remoteAccessService } from '../services/remote-access'
import { handleIpc } from './handle'

export function registerRemoteAccessHandlers(): void {
  handleIpc(IPC.IPC_REMOTE_ACCESS_STATUS, async () => remoteAccessService.getStatus())
  handleIpc(IPC.IPC_REMOTE_ACCESS_START, async () => {
    await remoteAccessService.start()
    return remoteAccessService.getStatus()
  })
  handleIpc(IPC.IPC_REMOTE_ACCESS_STOP, async () => {
    await remoteAccessService.stop()
    return remoteAccessService.getStatus()
  })
  handleIpc(IPC.IPC_REMOTE_ACCESS_PAIR, async () => {
    await remoteAccessService.pair()
    return remoteAccessService.getStatus()
  })
  handleIpc(IPC.IPC_REMOTE_ACCESS_REVOKE, async () => {
    await remoteAccessService.revoke()
    return remoteAccessService.getStatus()
  })
  // 账号口令只在这里过一次手:校验、登录、落 keystore 都在服务里,错误信息不回显口令。
  handleIpc(IPC.IPC_REMOTE_ACCESS_LOGIN, async (_event, username: unknown, password: unknown) => {
    await remoteAccessService.login(username, password)
    return remoteAccessService.getStatus()
  })
  handleIpc(IPC.IPC_REMOTE_ACCESS_LOGOUT, async () => {
    await remoteAccessService.logout()
    return remoteAccessService.getStatus()
  })
  // 访问钥匙:已有则不换;要换先作废。载荷(含码)只在显式查看时给出,不进轮询的状态。
  handleIpc(IPC.IPC_REMOTE_ACCESS_KEY_CREATE, async () => {
    await remoteAccessService.keyCreate()
    return remoteAccessService.getStatus()
  })
  handleIpc(IPC.IPC_REMOTE_ACCESS_KEY_SHOW, async () => remoteAccessService.keyShow())
  handleIpc(IPC.IPC_REMOTE_ACCESS_KEY_REVOKE, async () => {
    await remoteAccessService.keyRevoke()
    return remoteAccessService.getStatus()
  })
}
