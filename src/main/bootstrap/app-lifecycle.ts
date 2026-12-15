// =============================================================
// App 启动生命周期 — app.whenReady 后的初始化序列
// (协议处理/日志/主题/db/窗口/IPC 注册/cron/飞书自启/托盘/更新检查)
// =============================================================

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getEnvApiKey } from '@earendil-works/pi-ai/compat'
import { debug } from '@shared/debug'
import { app, BrowserWindow } from 'electron'
import { registerAllHandlers } from '../ipc/index'
import { initAutoBackup } from '../services/backup-service'
import { channelManager } from '../services/channels/manager'
import { cronService } from '../services/cron-service'
import { dbService } from '../services/db-service'
import {
  ensureExtractedArchive,
  setDshImGate,
  setDshRuntimeGate,
} from '../services/dsh/bundled-archive'
import { configureDshNode } from '../services/dsh/dsh-node'
import { configureOfficeKit, prewarmOfficeKit } from '../services/dsh/office-kit-service'
import { configureDshCredentials } from '../services/dsh/provider-patch'
import {
  configureDshRuntime,
  resolveDshEntryPath,
  retargetPackagedDsh,
} from '../services/dsh/runtime'
import { ensureActiveEaaToolBridge, stopActiveEaaToolBridge } from '../services/dsh/tool-bridge'
import { internalHostService } from '../services/internal-host-service'
import { keystoreService } from '../services/keystore-service'
import { resolveAppDataDir, resolveEaaDataDir } from '../services/paths'
import { resolveModel } from '../services/pi-ai/model-utils'
import { listProviders as listPiProviders } from '../services/pi-ai/providers'
import { remoteAccessService } from '../services/remote-access'
import { settingsService } from '../services/settings-service'
import { syncNativeTheme } from '../services/theme-service'
import { initTray, refreshTrayMenu } from '../services/tray-service'
import { updateService } from '../services/update-service'
import { webUiService } from '../services/webui-service'
import { sweepAtomicTmpResidue } from '../utils/atomic-write'
import { errText } from '../utils/err-text'
import { initLogger, log } from '../utils/logger'
import { openExternalUrl } from '../utils/open-external'
import { handleWindowClose } from './close-behavior'
import { bootT0, mainState } from './state'
import { createMainWindow, resolveAppIcon } from './window'

/** 启动分段耗时(诊断用): bootT0 起算的毫秒数 */
const sinceBoot = () => Math.round(performance.now() - bootT0)

async function showRecoveryPage(win: BrowserWindow, title: string, message: string): Promise<void> {
  const html =
    '<!doctype html><html><head><meta charset="utf-8"><title>' +
    title +
    '</title></head><body style="font-family:system-ui;background:#111418;color:#e6e6e6;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="max-width:520px;padding:24px;line-height:1.7"><h2 style="margin:0 0 12px">' +
    title +
    '</h2><p style="color:#9aa0a6">' +
    message +
    '</p></div></body></html>'
  win.once('ready-to-show', () => win.show())
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
}

export async function startApp(): Promise<void> {
  log('info', 'main', `[Startup] whenReady -> startApp at ${sinceBoot()}ms`)

  // T5: 初始化日志系统(从 settings 读 logLevel,劫持 console)
  // DEBUG_LOG_LEVEL 环境变量优先级最高(调试时强制覆盖 settings),否则用 settings.general.logLevel
  const settingsLogLevel = settingsService.getSettings().general.logLevel
  const initialLogLevel = debug.logLevel ?? settingsLogLevel
  initLogger(initialLogLevel)

  // 原子写残留清扫(2026-09-05 根因修复): 崩溃遗留的 *.tmp.<pid>.<ts>.<rand>
  // boot 期一次性执行,异步不阻塞启动;覆盖三个 atomicWrite 落盘根
  void sweepAtomicTmpResidue([
    app.getPath('userData'),
    resolveAppDataDir(),
    resolveEaaDataDir(),
  ]).then((n) => {
    if (n > 0) log('info', 'main', `[Startup] swept ${n} atomic-write tmp residue files`)
  })
  // dsh 子进程的工作目录(session log 落点)。services 层不 import electron,
  // 因此在这里注入 userData,而不是让 dsh/runtime 去依赖 electron。
  // dshBin 同样必须在这里注入：打包态主进程在 app.asar 内,而 SDK 起的纯 node
  // 子进程读不到归档,只能给它归档外(app.asar.unpacked)的真实路径。
  const dshBin = resolveDshEntryPath(app.getAppPath())
  const nodeFile = process.platform === 'win32' ? 'node.exe' : 'node'
  const packagedNode = join(process.resourcesPath, 'dsh-node', nodeFile)
  const devNode = join(app.getAppPath(), 'vendor', 'dsh-node', nodeFile)
  configureDshNode(
    existsSync(packagedNode) ? packagedNode : existsSync(devNode) ? devNode : undefined,
  )
  // office 转 PDF 组件：安装包只带随包 zip（184MB/735 文件不再预解压，安装
  // 少写 735 个文件），首次需要时本地解压到 userData/dsh-extra-modules（不
  // 联网），dsh 子进程经 NODE_PATH 解析；在线下载降级为 zip 损坏修复通道。
  const extraModulesDir = join(app.getPath('userData'), 'dsh-extra-modules')
  configureOfficeKit({
    extraModulesDir,
    manifestPath: app.isPackaged
      ? join(process.resourcesPath, 'config', 'office-kit.json')
      : join(app.getAppPath(), 'config', 'office-kit.json'),
    appVersion: app.getVersion(),
    bundledPkgDir: app.isPackaged
      ? join(
          process.resourcesPath,
          'app.asar.unpacked',
          'node_modules',
          '@deepseek-ai',
          'libreoffice-kit-win32-x64',
        )
      : join(app.getAppPath(), 'node_modules', '@deepseek-ai', 'libreoffice-kit-win32-x64'),
    bundledZipDir: app.isPackaged
      ? join(process.resourcesPath, 'office-kit')
      : join(app.getAppPath(), 'build', 'office-kit'),
  })
  configureDshRuntime({
    cwd: app.getPath('userData'),
    dshBin,
    // patch 里钉住的那条路由要带 models 条目，模型字段以 app 的 pi 目录为准
    routeModel: (route, modelId) => resolveModel(route, modelId),
    // 开发态官方目录在仓库根的 node_modules；打包态等 retargetPackagedDsh
    // 把 catalogRoot 指到解压后的 dsh-bundles/dsh-runtime。
    catalogRoot: app.isPackaged ? undefined : app.getAppPath(),
    sdkHome: join(app.getPath('userData'), 'dsh-sdk-home'),
    toolsDir: app.isPackaged
      ? join(process.resourcesPath, 'eaa-tools')
      : join(app.getAppPath(), 'vendor', 'eaa-tools'),
    extraModulesDir,
  })
  if (app.isPackaged) {
    const userData = app.getPath('userData')
    const resources = process.resourcesPath
    const extractRuntime = () =>
      ensureExtractedArchive({
        manifestPath: join(resources, 'config', 'dsh-runtime.json'),
        zipDir: join(resources, 'dsh-runtime'),
        destDir: join(userData, 'dsh-bundles', 'dsh-runtime'),
        marker: join('node_modules', '@deepseek-ai', 'dsh-scope', 'package.json'),
      }).then((result) => {
        if (result.ok) retargetPackagedDsh(result.root)
        else log('warn', 'main', `[Startup] dsh runtime archive: ${result.error}`)
        return result
      })
    // 结果交给闸门:列服务商 / 列模型要等它,失败时把原因带到界面上(2026-12-15);
    // 「再解一次」的办法也交给它——解压失败后界面上的「重试」才会真的再解压
    setDshRuntimeGate(extractRuntime(), extractRuntime)
    const imTask = ensureExtractedArchive({
      manifestPath: join(resources, 'config', 'dsh-im.json'),
      zipDir: join(resources, 'dsh-im'),
      destDir: join(userData, 'dsh-bundles', 'dsh-im'),
      marker: join('node_modules', 'qrcode', 'package.json'),
    }).then((result) => {
      if (!result.ok) log('warn', 'main', `[Startup] dsh-im archive: ${result.error}`)
      return result.ok ? result.root : undefined
    })
    setDshImGate(imTask)
  }
  if (!dshBin && !app.isPackaged) {
    log(
      'warn',
      'main',
      '[Startup] 未能定位 dsh 子进程入口(@deepseek-ai/dsh 未随包解出?)——dsh 后端的 AI 调用会失败',
    )
  }
  // dsh 子进程的凭据来源：app 存的 provider key 经 subprocess 环境注入，
  // 这样切到 dsh 后端不必让用户再去 dsh 自己的配置里填一遍 key。
  // key 与改名表都以函数注入：dsh/* 模块图不能静态依赖 electron（单测跑在 node 里）。
  // 只在环境变量里存 key 的 provider 名单：pi 的目录读取是异步的，而 patch 生成是同步
  // 的 ⇒ 启动时算一次。进程环境变量此后不会再变，所以这份缓存不会滞后。
  const envKeyedProviderIds: string[] = []
  listPiProviders()
    .then((providers) => {
      for (const p of providers) if (getEnvApiKey(p.id)) envKeyedProviderIds.push(p.id)
    })
    .catch((err: unknown) => {
      log(
        'warn',
        'main',
        `[Startup] 环境变量密钥探测失败(忽略,仅影响 env-only 用法): ${errText(err)}`,
      )
    })
  configureDshCredentials({
    listProviders: () => keystoreService.listProviders(),
    getApiKey: (providerId) => keystoreService.getApiKey(providerId),
    dshRoutes: () => settingsService.getSettings().models?.dshRoutes,
    // 路由级覆盖的来源：自定义 Base URL、retry.*、cacheRetention、自定义模型列表。
    // 不注入的话 dsh 子进程只带 apiKeyEnv，用户配的网关会被静默忽略。
    modelsSettings: () => settingsService.getSettings().models,
    // 只在环境变量里存 key 的用户：pi 后端本来就能跑，dsh 后端不声明路由就会
    // no adapter registered —— 同一个 getEnvApiKey 口径喂给子进程才算等价替换。
    envApiKey: (providerId) => getEnvApiKey(providerId),
    // provider 清单要 await（pi 的 listProviders 是异步的），patch 是同步读的
    // ⇒ 启动时算一次缓存。环境变量本身也是进程启动时就固定的，不会有滞后。
    envKeyedProviders: () => envKeyedProviderIds,
  })
  // 教师对话固定走 dsh。旧设置里的 agentRuntime=pi 不再跳过工具桥。
  try {
    const bridge = await ensureActiveEaaToolBridge({ patchDir: app.getPath('userData') })
    // 只记端口：token 在 patch 文件里，不进日志
    log('info', 'main', `[Startup] eaa 工具桥已就绪 :${bridge.port}（端点按 agent 运行挂载）`)
  } catch (err) {
    log('error', 'main', `[Startup] eaa 工具桥启动失败: ${errText(err)}`)
  }
  app.once('before-quit', () => {
    void stopActiveEaaToolBridge()
    void remoteAccessService.shutdown().catch((err) => {
      log('warn', 'main', `remote access shutdown failed: ${errText(err)}`)
    })
  })
  log(
    'info',
    'main',
    `Logger initialized at level=${initialLogLevel}${debug.logLevel ? ' (from DEBUG_LOG_LEVEL)' : ''}`,
  )

  // 适配 Electron 39/40: 记录硬件加速状态,便于诊断渲染/性能问题
  // app.isHardwareAccelerationEnabled() 在 E39 引入,做防御性检测兼容旧版。
  // 类型断言:已安装的 electron 类型(E33)可能尚未声明该方法,运行时用 typeof 守卫。
  const appWithHwAccel = app as typeof app & { isHardwareAccelerationEnabled?: () => boolean }
  if (typeof appWithHwAccel.isHardwareAccelerationEnabled === 'function') {
    log(
      'info',
      'main',
      `Hardware acceleration: ${appWithHwAccel.isHardwareAccelerationEnabled() ? 'enabled' : 'disabled'}`,
    )
  }

  // 适配 Electron 33/36: 同步 settings.general.theme 到 nativeTheme,
  // 让原生 UI (托盘菜单/系统对话框) 明暗跟随 app 设置
  syncNativeTheme()

  // P2-4: 初始化 SQLite,失败不阻塞主流程
  await dbService.init()

  const appIcon = resolveAppIcon()

  const win = createMainWindow(appIcon)

  // 启用远程调试(在 app.whenReady 顶部已 appendSwitch,这里只是占位日志)
  mainState.mainWindow = win

  // 注册所有 IPC 处理器（同步注册 + 异步初始化）。Web 模式是唯一正常路径，
  // 关键 handler 注册失败必须 fail-closed，不能带着残缺 registry 启动页面。
  try {
    await registerAllHandlers(win)
  } catch (err) {
    log('error', 'main', `[Startup] registerAllHandlers failed: ${errText(err)}`)
    await showRecoveryPage(
      win,
      '桌面服务初始化失败',
      '业务处理器未能完整注册，界面暂不可用。请关闭应用后重新启动；若反复出现，请查看日志目录下的 main-*.log。',
    )
    return
  }

  // R2+(2026-08-28 流畅度审计): loadURL 提前 — handler 注册完成即加载渲染层,
  // cron/飞书/托盘/更新检查改在首帧之后初始化,EAA doctor 已后台预热
  // 外部链接在系统浏览器中打开(https/mailto 白名单,其余协议拒绝)
  win.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalUrl(url)
    return { action: 'deny' }
  })

  // 启动顺序硬约束: handlers → 内部 Host(取得实际端口) → 加载页面。
  // 开发态也走同一 Host，只把静态资源与 HMR 代理到 Vite，不再走 preload IPC。
  const isDev = process.env.NODE_ENV === 'development' || Boolean(process.env.VITE_DEV_SERVER_URL)
  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173'
  try {
    await internalHostService.start(isDev ? devUrl : undefined)
  } catch (err) {
    log('error', 'main', `[Startup] internal host failed: ${errText(err)}`)
    await showRecoveryPage(
      win,
      '桌面服务启动失败',
      '内部服务未能启动，界面暂不可用。请关闭应用后重新启动；若反复出现，请查看日志目录下的 main-*.log。',
    )
    return
  }

  // W3：直接加载 loopback 同源入口；token 仅用于首次 Cookie 引导。
  let appUrl = internalHostService.entryUrl()
  await win.loadURL(appUrl)
  appUrl = internalHostService.pageUrl()
  if (isDev) win.webContents.openDevTools({ mode: 'detach' })

  // 监听渲染进程控制台消息，输出到主进程
  win.webContents.on('console-message', (_event, level, message, _line, sourceId) => {
    const prefix = `[Renderer ${level}]`
    console.log(`${prefix} ${message} (${sourceId})`)
  })

  // 监听渲染进程崩溃
  // P1-4(09-13 深查 A5): 此前仅记日志 — 渲染进程崩溃后白屏,只能手动重启。
  // 现在自动 reload,限 3 次/本次启动防崩溃循环;超限保留日志等用户处理。
  // 09-13 13:40 renderer ErrorBoundary 连环错误实证渲染层确实会坏。
  let rendererReloadCount = 0
  const RENDERER_MAX_AUTO_RELOAD = 3
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[Renderer] Process gone: ${details.reason} (exitCode=${details.exitCode})`)
    if (details.reason === 'clean-exit') return
    if (rendererReloadCount >= RENDERER_MAX_AUTO_RELOAD) {
      log(
        'error',
        'main',
        `[Renderer] Auto-reload limit reached (${rendererReloadCount}), giving up — please restart the app`,
      )
      return
    }
    rendererReloadCount++
    log('warn', 'main', `[Renderer] Auto-reload ${rendererReloadCount}/${RENDERER_MAX_AUTO_RELOAD}`)
    setTimeout(() => {
      try {
        win.webContents.reload()
      } catch (err) {
        log('warn', 'main', `[Renderer] Auto-reload failed: ${errText(err)}`)
      }
    }, 500)
  })

  // 监听页面加载失败
  // P1-4(09-13 深查 A6): 此前仅记日志 — app:// 加载失败即白屏。
  // 现在: 主帧失败(忽略 -3 ABORTED 重载竞态) → 1s 后重试一次;
  // 再失败 → data: URL 兜底页(给出可读指引,不再是纯白屏)。
  let loadRetryDone = false
  win.webContents.on('did-fail-load', (_event, errorCode, errorDesc, validatedURL, isMainFrame) => {
    log(
      'error',
      'main',
      `[Renderer] Load failed: ${errorCode} ${errorDesc} URL=${validatedURL} mainFrame=${isMainFrame}`,
    )
    if (!isMainFrame || errorCode === -3 /* ERR_ABORTED: reload 竞态 */) return
    if (loadRetryDone) {
      const fallbackHtml =
        'data:text/html;charset=utf-8,' +
        encodeURIComponent(
          '<html><body style="font-family:system-ui;background:#111418;color:#e6e6e6;' +
            'display:flex;align-items:center;justify-content:center;height:100vh;margin:0">' +
            '<div style="text-align:center;max-width:420px">' +
            '<h2 style="margin:0 0 12px">页面加载失败</h2>' +
            '<p style="color:#9aa0a6;line-height:1.6">界面资源加载连续失败。<br/>' +
            '请关闭应用后重新启动;若反复出现,请查看日志目录下的 main-*.log。</p>' +
            '</div></body></html>',
        )
      win.loadURL(fallbackHtml).catch(() => {})
      return
    }
    loadRetryDone = true
    setTimeout(() => {
      log('warn', 'main', '[Renderer] Retrying loadURL after did-fail-load')
      win.loadURL(appUrl).catch(() => {})
    }, 1000)
  })

  // 初始化完成后显示窗口
  win.once('ready-to-show', () => {
    log('info', 'main', `[Startup] ready-to-show at ${sinceBoot()}ms`)
    // 双重保险: 在 show 前再次设置图标,确保 Windows 任务栏正确显示
    if (appIcon) win.setIcon(appIcon)
    win.show()
  })

  // 注册飞书 Bitable 定时同步任务
  cronService.registerBitableSync()

  // M33: 按设置注册定时自动备份 cron 任务(开关开启时挂到 cron 调度,关闭时移除)
  cronService.registerAutoBackup()

  // 启动自动备份调度(每小时检查一次设置,到期则备份并清理旧备份)
  initAutoBackup()

  // 飞书、企微、钉钉、QQ、微信等由 dsh-im 接入，这里不再拉起那批旧适配器。
  // 插件没覆盖的本机频道仍按原逻辑自启。
  try {
    channelManager.setWindow(win)
    await channelManager.autoStart()
  } catch (err) {
    log('warn', 'main', `channels auto-start skipped: ${err}`)
  }

  // 读取设置，按需创建系统托盘(委托给 tray-service)
  // Linux headless/无托盘环境: new Tray 会抛异常, 捕获后降级为无托盘模式, 不阻塞启动
  try {
    initTray(win)
  } catch (err) {
    console.warn(`[Main] Tray init failed, degraded to no-tray mode: ${errText(err)}`)
  }

  webUiService.setStatusListener(() => {
    try {
      refreshTrayMenu()
    } catch {
      /* tray 可能未创建 */
    }
  })
  void webUiService.init()
  // 远程访问与局域网 WebUI 完全独立；默认关闭，初始化失败只记状态，不阻塞首屏。
  void remoteAccessService.init().catch((err) => {
    log('warn', 'main', `remote access init failed: ${errText(err)}`)
  })

  // 闲时预热：连接中心依赖随包直装，预热通常直接命中标记立即返回（不联网）；
  // office 转 PDF 组件随包是 zip，预热就是这次本地解压（首启 15s 后台完成，
  // 教师首次 AI 转换不用等）。只有随包 zip 也损坏时才会在这里触发在线修复。
  // 失败静默，真正使用/点开时会带进度重试。
  // dsh-im 预热走动态 import：bootstrap 不静态依赖 IPC 注册表（那会把整个
  // handler 图拉进启动模块，单测的模块 mock 也会被牵连）。
  setTimeout(() => {
    void import('../ipc/dsh-im-handlers').then((m) => m.prewarmDshImDeps())
    prewarmOfficeKit()
  }, 15_000)

  // 启动后延迟检查更新（避免启动卡顿）
  // L-6 修复: 保存 timer 引用,退出时清理
  mainState.updateCheckTimer = setTimeout(() => {
    try {
      const s = settingsService.getSettings()
      if (s.general.autoUpdate) {
        updateService
          .checkForUpdates()
          .then(async (info) => {
            if (info.hasUpdate) {
              log('info', 'main', `Update available: v${info.latestVersion}`)
              // MEDIUM 修复: await showUpdateDialog,避免其内部 reject 成为 unhandled rejection
              await updateService.showUpdateDialog()
            }
          })
          .catch((err) => {
            log('warn', 'main', `Auto-update check failed: ${err}`)
          })
      }
    } catch {
      /* settings 未就绪时忽略 */
    }
  }, 5000)

  // 关闭事件拦截
  win.on('close', (event) => {
    handleWindowClose(win, event)
  })

  win.on('closed', () => {
    mainState.mainWindow = null
  })

  app.on('activate', () => {
    if (mainState.mainWindow) {
      mainState.mainWindow.show()
    } else if (BrowserWindow.getAllWindows().length === 0) {
      app.relaunch()
      app.exit(0)
    }
  })
}
