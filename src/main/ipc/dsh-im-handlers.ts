// =============================================================
// dsh-im 连接中心 IPC 与桌面可选子视图
//
// Web 流程只使用 open/status/stop 和固定 /im/ 同源入口。桌面
// WebContentsView 仍是可选优化；所有状态统一从 Host 事件出口分发。
// =============================================================

import { dirname, join } from 'node:path'
import type {
  DshImBounds,
  DshImHostStatus,
  DshImOpenResult,
  DshImShowResult,
} from '@shared/api/dsh-im'
import * as IPC from '@shared/ipc-channels'
import type { Rectangle } from 'electron'
import { app, type BrowserWindow, shell, WebContentsView } from 'electron'
import { waitForDshImRoot, waitForDshRuntime } from '../services/dsh/bundled-archive'
import { resolveSystemNode } from '../services/dsh/dsh-node'
import {
  prepareDshImEducationLaunch,
  releaseDshImEducationLaunch,
} from '../services/dsh/im-education'
import {
  DSH_IM_INSTALL_STAMP,
  DSH_IM_STAMP,
  type DshImHostSupervisorEvent,
  DshImWebHost,
  emitDshImHostEvent,
  onDshImHostEvent,
} from '../services/dsh/im-host'
import { readEducationPluginInstall } from '../services/dsh/plugin-status'
import {
  getConfiguredDshBin,
  isElectronMainProcess,
  resolveDshEntryPath,
} from '../services/dsh/runtime'
import { sendToRenderer } from './broadcast'
import { handleIpc, isWebUiNativeDeniedEvent } from './handle'

let unsubscribeHostEvents: (() => void) | null = null

let mainWindow: BrowserWindow | null = null
let host: DshImWebHost | null = null
let view: WebContentsView | null = null
let boot: Promise<DshImShowResult & { url?: string }> | null = null
let visible = false
let pageLoad: Promise<void> | null = null
/** 后到的 show 作废先到的摆放，避免缩放时旧坐标盖住新坐标。 */
let boundsTicket = 0

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

async function imRoot(): Promise<string> {
  if (!app.isPackaged) return join(app.getAppPath(), 'vendor', 'dsh-im')
  const extracted = await waitForDshImRoot()
  if (!extracted) throw new Error('连接中心组件没有解压出来，请重新安装应用')
  return extracted
}

function toolsRoot(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'eaa-tools')
    : join(app.getAppPath(), 'vendor', 'eaa-tools')
}

/** 仅供固定 /im 代理在主进程内取得宿主；不是 Renderer/Web 可达接口。 */
export async function getDshImHost(): Promise<DshImWebHost> {
  return getHost()
}

async function getHost(): Promise<DshImWebHost> {
  if (!host) {
    await waitForDshRuntime()
    host = new DshImWebHost({
      home: join(app.getPath('userData'), 'dsh-web-home'),
      dshBin: getConfiguredDshBin() ?? resolveDshEntryPath(app.getAppPath()) ?? '',
      imDir: await imRoot(),
      toolsDir: toolsRoot(),
      execPath: resolveSystemNode() ?? process.execPath,
      electronAsNode: resolveSystemNode() === undefined && isElectronMainProcess(),
      extraModulesDir: officeKitDir(),
      // 打包态的运行时归档只留连接中心用得到的官方界面包，要停用的行记在清单里；开发态没有清单
      runtimeManifestPath: app.isPackaged
        ? join(process.resourcesPath, 'config', 'dsh-runtime.json')
        : undefined,
      prepareLaunch: (patchDir) =>
        prepareDshImEducationLaunch({ patchDir, win: mainWindow ?? undefined }),
      releaseLaunch: releaseDshImEducationLaunch,
      readInstallStatus,
      // 宿主事件统一出口负责 progress/closed/install；这里只清理桌面优化缓存。
      onSupervisorEvent: (event: DshImHostSupervisorEvent) => {
        if (event.type === 'exit') invalidateHostCaches()
      },
    })
  }
  return host
}

/** 按需组件目录：office-kit-service 解压根，dsh web 子进程经 NODE_PATH 解析。 */
function officeKitDir(): string {
  return join(app.getPath('userData'), 'dsh-extra-modules')
}

/**
 * 闲时预热连接中心依赖（只装依赖、不起 web）。
 * 应用启动后由 app-lifecycle 延迟调度一次；失败不提示，点开时会重试。
 */
export function prewarmDshImDeps(): void {
  void getHost().then((host) => host.prewarmDeps())
}

function asBounds(raw: DshImBounds): Rectangle | null {
  const x = Number(raw?.x)
  const y = Number(raw?.y)
  const width = Number(raw?.width)
  const height = Number(raw?.height)
  if (![x, y, width, height].every((n) => Number.isFinite(n))) return null
  if (width < 8 || height < 8) return null
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  }
}

function ensureView(win: BrowserWindow): WebContentsView {
  if (view && !view.webContents.isDestroyed()) return view
  view = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  const ownedView = view
  ownedView.webContents.on('render-process-gone', () => {
    if (view !== ownedView) return
    invalidateViewCaches()
    emitDshImHostEvent({ type: 'closed', reason: 'render-process-gone' })
  })
  view.webContents.setWindowOpenHandler(({ url }) => {
    let parsed: URL | null = null
    try {
      parsed = new URL(url)
    } catch {
      parsed = null
    }
    // 登录回跳还在本机 dsh web 上，留在这块视图里；外站交给系统浏览器。
    if (parsed && isLoopbackHost(parsed.hostname) && view && !view.webContents.isDestroyed()) {
      void view.webContents.loadURL(url)
      return { action: 'deny' }
    }
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  view.webContents.on('will-navigate', (event, url) => {
    const current = view?.webContents.getURL()
    if (!current || current === 'about:blank') return
    let next: URL
    let base: URL
    try {
      next = new URL(url)
      base = new URL(current)
    } catch {
      return
    }
    if (next.origin === base.origin) return
    // dsh-im 在 127.0.0.1 被 403 时会改走 localhost，这仍是同一块本机页面。
    if (isLoopbackHost(next.hostname) && isLoopbackHost(base.hostname)) return
    event.preventDefault()
    if (next.protocol === 'https:' || next.protocol === 'http:') void shell.openExternal(url)
  })
  view.webContents.on('before-input-event', (event, input) => {
    const close =
      input.type === 'keyDown' &&
      (input.key === 'Escape' ||
        (input.alt && !input.control && !input.meta && (input.key === 'c' || input.key === 'C')))
    if (!close) return
    event.preventDefault()
    hideView(win)
    emitDshImHostEvent({ type: 'closed' })
  })
  return view
}

function place(win: BrowserWindow, bounds: Rectangle): void {
  const child = ensureView(win)
  // Electron 43 在这块子视图已经挂上之后，再 setBounds 经常只改宽高、把 x 留在 0。
  // 先摘下来，用一个不同的 x 写一次，再写成测量值，getBounds 才和窗口坐标一致。
  if (win.contentView.children.includes(child)) win.contentView.removeChildView(child)
  child.setBounds({ x: 0, y: 0, width: 1, height: 1 })
  win.contentView.addChildView(child)
  child.setBounds({ ...bounds, x: bounds.x + 1 })
  child.setBounds(bounds)
  const got = child.getBounds()
  if (got.x !== bounds.x || got.y !== bounds.y) {
    console.error(
      `[dsh-im] place asked=${bounds.x},${bounds.y} ${bounds.width}x${bounds.height} got=${got.x},${got.y} ${got.width}x${got.height}`,
    )
  }
}

function hideView(win: BrowserWindow): void {
  visible = false
  if (!view) return
  try {
    win.contentView.removeChildView(view)
  } catch {
    // 窗口已经关了
  }
}

function invalidateViewCaches(): void {
  pageLoad = null
  boundsTicket += 1
  visible = false
  const current = view
  view = null
  if (current) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.contentView.removeChildView(current)
      } catch {
        // 主窗口可能正在关闭
      }
    }
    if (!current.webContents.isDestroyed()) {
      try {
        current.webContents.close()
      } catch {
        // renderer 已崩溃时 close 可能同步抛错；缓存仍已失效
      }
    }
  }
}

function invalidateHostCaches(): void {
  boot = null
  invalidateViewCaches()
}

async function ensureBoot(): Promise<DshImShowResult & { url?: string }> {
  if (!boot) {
    boot = getHost().then((host) =>
      host
        .open()
        .then((result) => {
          if (!result.ok) boot = null
          return result
        })
        .catch((err: unknown) => {
          boot = null
          return { ok: false, error: err instanceof Error ? err.message : String(err) }
        }),
    )
  }
  return boot
}

export async function stopDshImHost(): Promise<void> {
  invalidateHostCaches()
  const current = host
  host = null
  await current?.stop()
}

function readInstallStatus() {
  return readEducationPluginInstall({
    vendorRoot: dirname(toolsRoot()),
    sdkHome: join(app.getPath('userData'), 'dsh-sdk-home'),
    webHome: join(app.getPath('userData'), 'dsh-web-home'),
    imStampName: DSH_IM_STAMP,
    imStampValue: DSH_IM_INSTALL_STAMP,
  })
}

async function ensureWebOpen(): Promise<DshImOpenResult> {
  try {
    const result = await (await getHost()).open()
    // 只把固定同源入口交给 React；内部带 token 的 URL 不跨 IPC 边界。
    return result.ok ? { ok: true, url: '/im/' } : { ok: false, error: result.error }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function registerDshImHandlers(win: BrowserWindow): void {
  mainWindow = win
  unsubscribeHostEvents?.()
  unsubscribeHostEvents = onDshImHostEvent((event) => {
    if (event.type === 'progress') sendToRenderer(win, IPC.IPC_DSH_IM_PROGRESS, event.progress)
    if (event.type === 'closed') sendToRenderer(win, IPC.IPC_DSH_IM_CLOSED, undefined)
    if (event.type === 'install') sendToRenderer(win, IPC.IPC_DSH_IM_INSTALL, event.install)
  })

  handleIpc(IPC.IPC_DSH_IM_OPEN, async () => ensureWebOpen())
  handleIpc(IPC.IPC_DSH_IM_STATUS, async (): Promise<DshImHostStatus> => {
    const current = await getHost()
    return current.status()
  })
  handleIpc(IPC.IPC_DSH_IM_STOP, async () => {
    await stopDshImHost()
    return { ok: true }
  })

  handleIpc(IPC.IPC_DSH_IM_SHOW, async (event, bounds: DshImBounds) => {
    if (isWebUiNativeDeniedEvent(event)) {
      return {
        ok: false,
        error: 'WebUI 不能打开主机原生连接中心视图，请在桌面端操作',
        code: 'WEBUI_NATIVE_CAPABILITY_DENIED',
      }
    }
    const next = asBounds(bounds)
    if (!next) return { ok: false, error: '连接中心区域还没有布局好' }
    if (win.isDestroyed()) return { ok: false, error: '主窗口已经关闭' }
    visible = true
    const ticket = ++boundsTicket
    const result = await ensureBoot()
    if (ticket !== boundsTicket || !visible || win.isDestroyed())
      return result.ok ? { ok: true } : result
    if (!result.ok || !result.url)
      return { ok: false, error: result.error || 'IM 面板没有返回地址' }
    const child = ensureView(win)
    if (!pageLoad) {
      const loading: Promise<void> = child.webContents.loadURL(result.url).catch((err: unknown) => {
        if (pageLoad === loading) pageLoad = null
        throw err
      })
      pageLoad = loading
    }
    await pageLoad
    if (ticket !== boundsTicket || !visible || win.isDestroyed()) return { ok: true }
    const wasPlaced = win.contentView.children.includes(child)
    place(win, next)
    // 第一次贴上才把键盘交给 IM 页。之后只为对齐改位置，再 focus 会把正在点的
    // 「数据同步」或主窗口输入抢走。
    if (!wasPlaced && !child.webContents.isDestroyed()) child.webContents.focus()
    return { ok: true }
  })

  handleIpc(IPC.IPC_DSH_IM_HIDE, async (event) => {
    if (isWebUiNativeDeniedEvent(event)) {
      return {
        ok: false,
        error: 'WebUI 不能控制主机原生连接中心视图，请在桌面端操作',
        code: 'WEBUI_NATIVE_CAPABILITY_DENIED',
      }
    }
    if (!win.isDestroyed()) hideView(win)
  })

  handleIpc(IPC.IPC_DSH_IM_PLUGIN_INSTALL, async () => {
    const install = readInstallStatus()
    emitDshImHostEvent({ type: 'install', install })
    return install
  })
}
