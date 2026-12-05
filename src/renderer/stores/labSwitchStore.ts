// =============================================================
// labSwitchStore — 实验室管理总开关在渲染层的镜像 (Zustand)
// 侧栏、全局快捷键、命令面板、插件页与 /lab 路由共用同一份值:
//   const labEnabled = useLabSwitchStore((s) => s.labEnabled)
// 真值在主进程(general.labEnabled);App 启动时读一次,设置页保存 / 重置时同步。
// =============================================================

import { create } from 'zustand'
import { getAPI } from '../lib/ipc-client'

interface LabSwitchState {
  /** false 表示教师在设置里关闭了实验室管理 */
  labEnabled: boolean
  setLabEnabled: (value: boolean) => void
  loadLabSwitch: () => Promise<void>
}

export const useLabSwitchStore = create<LabSwitchState>((set) => ({
  labEnabled: true,
  setLabEnabled: (value) => set({ labEnabled: value }),
  loadLabSwitch: async () => {
    try {
      const settings = await getAPI().settings.get()
      set({ labEnabled: settings?.general?.labEnabled !== false })
    } catch {
      // 读不到设置时保持可见;主进程在总开关关闭时仍会拒绝台账读写,不会因此放开数据。
    }
  },
}))
