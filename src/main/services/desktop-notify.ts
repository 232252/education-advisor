// =============================================================
// desktop-notify — 主进程桌面通知的公共件
//
// 渠道连接失败(channel-handlers)与批完汇报(grading/completion)共用。
// 通知只是锦上添花: 系统不支持、构造或显示失败都只返回 false, 不向上抛,
// 不影响调用方的主流程。
// =============================================================

import { BrowserWindow, Notification } from 'electron'
import { errText } from '../utils/err-text'
import { log } from '../utils/logger'

/** 应用窗口是否在前台(任一个没销毁的窗口有焦点);取不到窗口列表按不在前台算 */
export function isAnyWindowFocused(): boolean {
  try {
    return BrowserWindow.getAllWindows().some((win) => !win.isDestroyed() && win.isFocused())
  } catch {
    return false
  }
}

export interface DesktopNotificationOptions {
  title: string
  body?: string
  /** 点了通知之后做什么(通常是把窗口叫到前面) */
  onClick?: () => void
}

/** 弹一条桌面通知;返回是否真的显示了 */
export function showDesktopNotification(options: DesktopNotificationOptions): boolean {
  try {
    if (!Notification.isSupported()) return false
    const notification = new Notification({
      title: options.title,
      body: options.body,
      silent: false,
    })
    if (options.onClick) {
      notification.on('click', () => {
        try {
          options.onClick?.()
        } catch (err) {
          log('warn', 'notify', `notification click handler failed: ${errText(err)}`)
        }
      })
    }
    notification.show()
    return true
  } catch (err) {
    log('warn', 'notify', `desktop notification failed: ${errText(err)}`)
    return false
  }
}

/** 把窗口叫到前面(通知被点时用);没有窗口或窗口已销毁时什么都不做 */
export function revealWindow(win: BrowserWindow | null | undefined): void {
  try {
    if (!win || win.isDestroyed()) return
    win.show()
    win.focus()
  } catch (err) {
    log('warn', 'notify', `reveal window failed: ${errText(err)}`)
  }
}
