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
}
