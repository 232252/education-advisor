// =============================================================
// 主窗口创建 — 应用图标解析 + BrowserWindow 构造
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import { BrowserWindow, nativeImage } from 'electron'
import { resolveIconPath } from '../services/tray-service'

/**
 * 解析应用图标:
 * - Windows 直接传 ICO 路径(而非 NativeImage), 保留 ICO 内全部尺寸帧
 * - Linux/macOS 传 nativeImage 加载 PNG,避免 ICO 解码 SIGSEGV 崩溃
 */
export function resolveAppIcon(): string | Electron.NativeImage | undefined {
  const iconPath = resolveIconPath()
  if (!iconPath) {
    console.warn('[Main] No icon found, using Electron default')
    return undefined
  }
  // 清晰度优化: Windows 直接传 ICO 路径(而非 NativeImage), 保留 ICO 内全部尺寸帧
  // (16/24/32/48/64/128/256), 标题栏/任务栏/Alt-Tab 各场景自动选最佳帧, 不再整体缩放。
  // Linux/macOS 适配: 传 .ico 路径给 BrowserWindow 会导致 Electron SIGSEGV 崩溃
  // (Chromium 无法解码 ICO), 必须改用 nativeImage 从高分辨率 PNG 加载。
  let appIcon: string | Electron.NativeImage | undefined
  const isIco = iconPath.toLowerCase().endsWith('.ico')
  if (isIco && process.platform === 'win32') {
    appIcon = iconPath
    console.log(`[Main] Window icon: ${iconPath} (multi-frame ICO)`)
  } else {
    // 非 Windows: 优先同目录最高分辨率 PNG 帧, 其次 icon.png, 最后原路径(可能已是 PNG)
    // 清晰度优化: 优先 1024 用于 Retina/HiDPI (200% DPR 下需 2x 物理像素),
    // 退到 512/256 兼容旧资源。Linux/macOS 用 nativeImage 加载,避免 ICO 解码崩溃。
    const dir = path.dirname(iconPath)
    const pngCandidates = [
      path.join(dir, 'icon-1024.png'),
      path.join(dir, 'icon-512.png'),
      path.join(dir, 'icon-256.png'),
      path.join(dir, 'icon.png'),
      ...(isIco ? [] : [iconPath]),
    ]
    const pngPath = pngCandidates.find((p) => p !== iconPath && fs.existsSync(p))
    const loadPath = pngPath ?? (isIco ? '' : iconPath)
    appIcon = loadPath ? nativeImage.createFromPath(loadPath) : nativeImage.createEmpty()
    console.log(
      `[Main] Window icon: ${loadPath || '(none)'} (${appIcon.getSize().width}x${appIcon.getSize().height}, platform=${process.platform})`,
    )
    if (appIcon.isEmpty()) {
      console.warn('[Main] Icon loaded but empty, falling back to default')
      appIcon = undefined
    }
  }
  return appIcon
}

/**
 * 桌面布局需要的最小内容区。紧凑布局的断点是 1023px (ADR 0025), 电脑窗口再窄也不该掉进去;
 * tests/main/main-window-min-content.test.ts 钉着这里的宽度始终比那个断点宽。
 */
export const MIN_CONTENT_WIDTH = 1024
export const MIN_CONTENT_HEIGHT = 640

/**
 * 按建窗口时量到的边框, 把最小尺寸从「内容区」换算成「外框」。
 *
 * minWidth / minHeight 是外框尺寸: Windows 上扣掉边框之后内容区只有 1008px —— 窗口拖到最窄
 * (小笔记本上贴到半屏, 正好被夹到最小宽度) 时页面会掉进紧凑布局, 侧边栏换成底部标签栏。
 * 用量到的边框而不是写死的数: 各平台、各主题的边框不一样, 建窗口时窗口被夹小过也不影响
 * (夹小的是外框和内容区一起)。边框只在建窗口的这一刻量 —— 建好之后再改尺寸会和页面加载抢先后。
 */
export function ensureDesktopMinimumSize(
  win: Pick<Electron.BrowserWindow, 'getSize' | 'getContentSize' | 'setMinimumSize'>,
): void {
  const [outerWidth, outerHeight] = win.getSize()
  const [contentWidth, contentHeight] = win.getContentSize()
  win.setMinimumSize(
    MIN_CONTENT_WIDTH + Math.max(0, outerWidth - contentWidth),
    MIN_CONTENT_HEIGHT + Math.max(0, outerHeight - contentHeight),
  )
}

/** 创建纯 Web 主窗口：无 preload/contextBridge，保留 Electron 沙箱。 */
export function createMainWindow(
  appIcon: string | Electron.NativeImage | undefined,
): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: MIN_CONTENT_WIDTH,
    minHeight: MIN_CONTENT_HEIGHT,
    title: 'Education Advisor',
    ...(appIcon ? { icon: appIcon } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      // W3：主窗口是纯 Web Renderer，不挂 preload/contextBridge。
      sandbox: true,
    },
    titleBarStyle: 'default',
    autoHideMenuBar: true,
    show: false,
  })
  ensureDesktopMinimumSize(win)
  return win
}
