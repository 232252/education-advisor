// =============================================================
// 关闭行为处理 — closeBehavior 设置(tray/exit/ask) + 飞书机器人退出确认
// =============================================================

import { app, type BrowserWindow, dialog } from 'electron'
import { feishuBotService } from '../services/channels/adapters/feishu/connection'
import { settingsService } from '../services/settings-service'
import { getTrayStatus, updateTray } from '../services/tray-service'
import { mainState } from './state'

/**
 * batch146: 「最小化到托盘」必须真的能最小化。
 * 原实现在托盘不可用时提示"已在设置中为您启用最小化到托盘",但直接
 * `settingsService.update('general.minimizeToTray', true)` 绕过了 IPC 处理器里的
 * `updateTray` 联动 —— 设置写了、托盘没建,教师关窗依然无处可最小化,
 * 下次启动前这个设置都不会生效。现在就地补建托盘并以实际结果为准:
 * 建成 → 隐藏窗口;建不成 → 如实告知(不再谎报已启用)。
 */
function tryEnableTrayAndHide(win: BrowserWindow): boolean {
  if (getTrayStatus().exists) {
    win.hide()
    return true
  }
  settingsService.update('general.minimizeToTray', true)
  updateTray(true)
  if (getTrayStatus().exists) {
    win.hide()
    return true
  }
  dialog.showMessageBox(win, {
    type: 'info',
    title: '无法最小化到托盘',
    message: '当前无法启用托盘图标(缺少图标文件或系统托盘不可用),窗口保持打开。',
    detail: '可以稍后在「设置 → 常规」中重试,或选择「直接退出」。',
    buttons: ['知道了'],
  })
  return false
}

export function handleWindowClose(win: BrowserWindow, event: Electron.Event): void {
  if (mainState.isQuitting) return

  const settings = settingsService.getSettings()
  const behavior = settings.general.closeBehavior

  switch (behavior) {
    case 'tray': {
      // 防御: 托盘不存在时(图标缺失或 minimizeToTray 被关闭)不能隐藏窗口,
      // 否则应用会"消失"且无法恢复 — 回退到询问对话框
      const { exists: trayAlive } = getTrayStatus()
      if (trayAlive) {
        event.preventDefault()
        win.hide()
      } else {
        // 托盘不可用,弹出询问对话框
        event.preventDefault()
        showCloseDialog(win)
      }
      break
    }

    case 'exit':
      // B6-1: 若飞书机器人正在运行,退出会断开其长连接(影响"远程访问")。
      // 先同步阻止关闭,再异步确认。
      event.preventDefault()
      confirmQuitIfNeeded(win)
      break

    default: {
      // 同步阻止关闭，然后异步弹对话框
      event.preventDefault()
      showCloseDialog(win)
      break
    }
  }
}

/** 关闭行为询问对话框（closeBehavior='ask' 或托盘不可用时的回退） */
function showCloseDialog(win: BrowserWindow): void {
  dialog
    .showMessageBox(win, {
      type: 'question',
      title: '关闭窗口',
      message: '您希望如何处理？',
      buttons: ['最小化到托盘', '直接退出', '取消'],
      defaultId: 0,
      cancelId: 2,
      checkboxLabel: '记住选择',
      checkboxChecked: false,
    })
    .then((result) => {
      const buttonIndex = result.response
      const remember = result.checkboxChecked

      if (buttonIndex === 2) {
        // 取消 — 什么都不做
        return
      }

      if (buttonIndex === 0) {
        // 若托盘不可用则如实告知并保持窗口(不再记 'tray' 造成每次关窗都绕回询问)
        applyTrayChoice(win, remember)
        return
      }

      if (remember) {
        settingsService.update('general.closeBehavior', 'exit')
      }
      mainState.isQuitting = true
      app.quit()
    })
    .catch(() => {
      /* dialog cancelled or error */
    })
}

/**
 * 关闭询问里的「最小化到托盘」分支:真的能最小化才记为 tray,
 * 记不住托盘时把 closeBehavior 落回 'ask'(否则下次关窗又会走 tray 分支再回退,
 * 教师每次都要多点一次)。
 */
function applyTrayChoice(win: BrowserWindow, remember: boolean): void {
  const ok = tryEnableTrayAndHide(win)
  if (!remember) return
  settingsService.update('general.closeBehavior', ok ? 'tray' : 'ask')
}

/**
 * B6-1: 真正退出前,若飞书机器人处于连接/连接中状态,弹确认框提醒用户
 * 退出会断开飞书长连接(导致无法再从飞书远程对话)。
 * bot 未运行时直接退出,不打扰用户。
 */
function confirmQuitIfNeeded(win: BrowserWindow): void {
  let botActive = false
  try {
    const st = feishuBotService.getStatus().status
    botActive = st === 'connected' || st === 'connecting'
  } catch {
    botActive = false
  }
  if (!botActive) {
    mainState.isQuitting = true
    app.quit()
    return
  }
  dialog
    .showMessageBox(win, {
      type: 'warning',
      title: '飞书机器人正在运行',
      message: '退出应用将断开飞书机器人的长连接，您将无法再从飞书远程对话。',
      buttons: ['最小化到托盘(保持运行)', '仍然退出', '取消'],
      defaultId: 0,
      cancelId: 2,
    })
    .then((result) => {
      if (result.response === 2) return // 取消
      if (result.response === 0) {
        // 最小化到托盘:托盘不可用时就地补建,仍失败则如实告知(保持窗口运行)
        tryEnableTrayAndHide(win)
      } else {
        mainState.isQuitting = true
        app.quit()
      }
    })
    .catch(() => {
      /* dialog cancelled */
    })
}
