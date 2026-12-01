import { isWebUiRuntime } from '../../lib/runtime-env'

export type WebNotificationPermission = 'default' | 'granted' | 'denied'

export function webNotificationPermission(): WebNotificationPermission | 'unsupported' {
  if (!isWebUiRuntime() || typeof Notification === 'undefined') return 'unsupported'
  return Notification.permission
}

/** 仅浏览器前台且用户已授权时发系统通知;应用内通知始终由 listener 写入。 */
export function showWebSystemNotification(title: string, message?: string): boolean {
  if (
    !isWebUiRuntime() ||
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted' ||
    document.visibilityState !== 'visible'
  ) {
    return false
  }
  try {
    new Notification(title, message ? { body: message } : undefined)
    return true
  } catch {
    // 部分移动浏览器实现了构造器但禁止页面创建通知,静默回退应用内通知。
    return false
  }
}

export async function requestWebSystemNotification(): Promise<
  WebNotificationPermission | 'unsupported'
> {
  const current = webNotificationPermission()
  if (current === 'unsupported' || current !== 'default') return current
  try {
    return await Notification.requestPermission()
  } catch {
    return 'default'
  }
}
