// =============================================================
// lab-switch — 实验室管理总开关
// 设置键 general.labEnabled。关闭时主进程在台账读写入口直接拒绝:
// 局域网 / 远程面也能调 lab:* IPC、智能体也能调台账工具,只藏 UI 挡不住。
// 只隐藏入口,不删台账数据。
// =============================================================

import { settingsService } from '../settings-service'

export const LAB_DISABLED_MESSAGE =
  '实验室已在设置里关闭。要继续使用,请在「设置 → 通用」里重新打开「启用实验室管理」。'

export function isLabEnabled(): boolean {
  return settingsService.getSettings().general?.labEnabled !== false
}

export function requireLabEnabled(): void {
  if (!isLabEnabled()) throw new Error(LAB_DISABLED_MESSAGE)
}
