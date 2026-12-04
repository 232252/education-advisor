// =============================================================
// useWebUiCapability — 订阅网关宣告的能力位
//
// W3 之后桌面主窗口也走同一条 Web 桥,isWebUiRuntime() 在桌面里同样为真,
// 不能再拿它区分「桌面 / 浏览器」。Host 策略把原生设备类通道(remote:* 等)
// 归为 native-device,远程面会剥掉这个能力——按能力位渲染,手机和局域网
// 浏览器里自然不出现、也不轮询。
// =============================================================

import { useSyncExternalStore } from 'react'
import { hasWebUiCapability, subscribeWebUiCapabilities } from './runtime-env'

/** 能力位可能晚于首屏到达(hello 在挂载之后),所以必须订阅而不是读一次。 */
export function useWebUiCapability(capability: string): boolean {
  return useSyncExternalStore(
    subscribeWebUiCapabilities,
    () => hasWebUiCapability(capability),
    () => false,
  )
}
