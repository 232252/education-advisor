// =============================================================
// eaa-lab 实验申请 IPC — 列表 / 审批 / 删除 / 签发一次性申请链接
// 申请数据由主进程持有(lab/applications.json),不经 Rust,也不写台账。
// 审批与删除对远程面的教师开放(business-write);签发链接要经中继,
// 属于远程访问管理,只在桌面端可用(native-device)。
// =============================================================

import * as IPC from '@shared/ipc-channels'
import { labApplicationsService } from '../services/lab/applications-service'
import { requireLabEnabled } from '../services/lab/lab-switch'
import { remoteAccessService } from '../services/remote-access'
import { fanoutWebUi } from './broadcast'
import { handleIpc } from './handle'

let fanoutWired = false

function requireObject(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} must be a non-null object`)
  }
  return value as Record<string, unknown>
}

function requireConfirmed(value: unknown): void {
  if (value !== true) throw new Error('explicit user confirmation is required')
}

export function registerLabApplicationHandlers(): void {
  // 申请人提交走网关而不是 IPC:变化经这里的扇出推给桌面、局域网与手机上的教师端。
  if (!fanoutWired) {
    fanoutWired = true
    labApplicationsService.onChange((event) => fanoutWebUi(IPC.IPC_LAB_APPLICATIONS_CHANGED, event))
  }

  handleIpc(IPC.IPC_LAB_APPLICATIONS, async () => {
    const data = await labApplicationsService.list()
    return { success: true, data }
  })

  handleIpc(IPC.IPC_LAB_APPLICATION_DECIDE, async (_event, params: unknown) => {
    const input = requireObject(params, 'params')
    requireConfirmed(input.confirmed)
    const data = await labApplicationsService.decide(input.id, input.decision, input.note)
    return { success: true, data }
  })

  handleIpc(IPC.IPC_LAB_APPLICATION_DELETE, async (_event, params: unknown) => {
    const input = requireObject(params, 'params')
    requireConfirmed(input.confirmed)
    const id = input.id
    if (typeof id !== 'string' || !id) throw new Error('id must be a non-empty string')
    await labApplicationsService.remove(id)
    return { success: true, data: { id } }
  })

  handleIpc(IPC.IPC_LAB_APPLY_SHARE, async () => {
    // 实验室关着时不签发链接(申请页拉目录时主进程还会再挡一次)。
    requireLabEnabled()
    const data = await remoteAccessService.createApply()
    return { success: true, data }
  })

  console.log('[IPC] Lab application handlers registered')
}
