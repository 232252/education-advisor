// =============================================================
// 系统 IPC 处理器
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import * as IPC from '@shared/ipc-channels'
import { app, type BrowserWindow, dialog } from 'electron'
import { dshRuntimeVersion } from '../services/dsh/dsh-version'
import { DSH_IM_VERSION } from '../services/dsh/im-url'
import { factoryResetAll } from '../services/factory-reset'
import { resolveAppDataDir } from '../services/paths'
import { updateService } from '../services/update-service'
import { getDownloadService } from '../services/webui/downloads'
import { isOpaqueFileId, resolveUploadedFile } from '../services/webui/file-plane'
import { webUiService } from '../services/webui-service'
import { validatePathSafety } from '../utils/sanitize'
import { sendToRenderer } from './broadcast'
import {
  getWebUploadsDir,
  handleIpc,
  isLoopbackWebAdminEvent,
  isWebUiInvokeEvent,
  isWebUiNativeDeniedEvent,
} from './handle'
import { invalidateSettingsGetCache } from './settings-handlers'

const WEBUI_NATIVE_ERROR = 'WebUI 不能调用主机原生能力，请在桌面端操作'
const WEBUI_NATIVE_DENIED = 'WEBUI_NATIVE_CAPABILITY_DENIED'

function webUiNativeDenied<T extends Record<string, unknown>>(result: T): T {
  return { ...result, success: false, error: WEBUI_NATIVE_ERROR, code: WEBUI_NATIVE_DENIED }
}

function webUiOwner(event: unknown): string {
  const clientId = (event as { clientId?: unknown } | null)?.clientId
  return typeof clientId === 'string' ? clientId : ''
}

/** 桌面文件对话框明确选择过的真实路径；仅这些文件可绕过允许根目录。 */
const selectedFiles = new Set<string>()

function isPathWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  )
}

async function resolveReadableFile(filePath: string): Promise<string> {
  if (!path.isAbsolute(filePath)) {
    throw new Error('filePath must be an absolute path inside an allowed root or a selected file')
  }
  const uploadsRoot = path.join(resolveAppDataDir(), 'webui-uploads')
  const realPath = await fsp.realpath(filePath)
  if (selectedFiles.has(realPath)) return realPath

  // WebUI 浏览器上传的唯一受控落盘根。realpath 同时封住根目录本身和文件为符号链接的逃逸。
  const realUploadsRoot = await fsp.realpath(uploadsRoot).catch(() => null)
  if (!realUploadsRoot || !isPathWithin(realUploadsRoot, realPath)) {
    throw new Error(
      'Access denied: filePath is outside allowed roots and was not selected by the user',
    )
  }
  return realPath
}

export function registerSysHandlers(win: BrowserWindow) {
  // M31: 更新下载进度推送 (参考 ollama:pull-progress 模式:
  // 主进程事件 → webContents.send,窗口销毁后静默跳过)
  updateService.setProgressListener((p) => {
    sendToRenderer(win, IPC.IPC_SYS_UPDATE_PROGRESS, p)
  })

  // 打开文件选择对话框
  // H-8 修复: 加 try-catch
  // WebUI 必须走浏览器 <input type="file"> + POST /upload,不能弹主机对话框
  handleIpc(
    IPC.IPC_SYS_OPEN_DIALOG,
    async (e, options: Electron.OpenDialogOptions) => {
      if (isWebUiNativeDeniedEvent(e)) {
        return webUiNativeDenied({ canceled: true, filePaths: [] })
      }
      const result = await dialog.showOpenDialog(win, options)
      if (!result.canceled) {
        for (const selected of result.filePaths) {
          // 授权规范化后的真实文件；读取时仍会做允许根/句柄复核。
          const realPath = await fsp.realpath(selected).catch(() => null)
          if (realPath) selectedFiles.add(realPath)
        }
      }
      return result
    },
    (msg) =>
      ({
        canceled: true,
        filePaths: [],
        error: msg,
      }) as Electron.OpenDialogReturnValue & { error: string },
  )

  // 保存文件对话框
  // H-8 修复: 加 try-catch
  handleIpc(
    IPC.IPC_SYS_SAVE_DIALOG,
    async (e, options: Electron.SaveDialogOptions) => {
      if (isWebUiInvokeEvent(e)) {
        // W1.2 TODO(gateway/access-policy): sys:save-dialog 需允许 teacher/business-write；
        // 本分支只创建受控 pending ticket，绝不调用 Electron dialog。
        const ownerClientId = webUiOwner(e)
        if (!ownerClientId) return webUiNativeDenied({ canceled: true, filePath: '' })
        const rawName =
          typeof options?.defaultPath === 'string'
            ? path.basename(options.defaultPath)
            : 'download.bin'
        const created = await getDownloadService().create({ filename: rawName, ownerClientId })
        return { canceled: false, filePath: created.reference, download: created.download }
      }
      return await dialog.showSaveDialog(win, options)
    },
    (msg) =>
      ({
        canceled: true,
        filePath: '',
        error: msg,
      }) as Electron.SaveDialogReturnValue & { error: string },
  )

  // R2-16: 版本号单一来源 — electron-builder 注入的 package.json version
  handleIpc(IPC.IPC_SYS_GET_VERSION, () => app.getVersion())

  // 底层运行时版本：dsh 走 dsh-version 单一来源（装配可覆盖），
  // dsh-im 走 im-url 的 pin，electron 取真实进程版本。About 页不再写死。
  handleIpc(IPC.IPC_SYS_GET_RUNTIME_VERSIONS, () => ({
    dsh: dshRuntimeVersion(),
    dshIm: DSH_IM_VERSION,
    electron: process.versions.electron ?? '',
  }))

  // 获取系统路径
  // P1-34: app.getPath 合法入参是固定枚举,运行时窄化,
  // 避免非法路径名(如 '../evil')导致 app.getPath 抛错
  handleIpc(IPC.IPC_SYS_GET_PATH, (e, name: string) => {
    if (isWebUiNativeDeniedEvent(e)) {
      return webUiNativeDenied({ success: false })
    }
    const validNames = [
      'home',
      'appData',
      'userData',
      'sessionData',
      'temp',
      'exe',
      'module',
      'desktop',
      'documents',
      'downloads',
      'music',
      'pictures',
      'videos',
      'recent',
      'logs',
      'crashDumps',
    ] as const
    if (!(validNames as readonly string[]).includes(name)) {
      return { success: false, error: `Invalid path name: ${name}` }
    }
    // P1-34: Parameters[...] 收窄替代 as any(上面已按 validNames 白名单校验)
    type ValidPathName = Parameters<typeof app.getPath>[0]
    return app.getPath(name as ValidPathName)
  })

  // 弹出更新对话框
  handleIpc(IPC.IPC_SYS_SHOW_UPDATE_DIALOG, async (e) => {
    if (isWebUiNativeDeniedEvent(e)) return webUiNativeDenied({ success: false })
    await updateService.showUpdateDialog()
    return { success: true }
  })

  // 检查更新
  // H-8 修复: 加 try-catch
  handleIpc(
    IPC.IPC_SYS_CHECK_UPDATE,
    async (e) => {
      if (isWebUiNativeDeniedEvent(e)) {
        return webUiNativeDenied({ hasUpdate: false, message: WEBUI_NATIVE_ERROR, enabled: false })
      }
      return await updateService.checkForUpdates()
    },
    (msg) =>
      ({
        hasUpdate: false,
        message: `检查更新失败: ${msg}`,
        enabled: false,
        error: msg,
      }) as Awaited<ReturnType<typeof updateService.checkForUpdates>> & { error: string },
  )

  // 下载更新 (M31: electron-updater,进度经 sys:update-progress 推送)
  // H-8 修复: 加 try-catch
  handleIpc(IPC.IPC_SYS_DOWNLOAD_UPDATE, async (e) => {
    if (isWebUiNativeDeniedEvent(e)) return webUiNativeDenied({ success: false })
    return await updateService.downloadUpdate()
  })

  // 重启并安装已下载的更新 (M31;portable 版返回 portable 标记提示手动替换)
  // H-8 修复: 加 try-catch
  handleIpc(
    IPC.IPC_SYS_INSTALL_UPDATE,
    async (e) => {
      if (isWebUiNativeDeniedEvent(e)) return webUiNativeDenied({ success: false, portable: false })
      return await updateService.installUpdate()
    },
    (msg) => ({ success: false, portable: false, error: msg }),
  )

  // 重启应用(备份恢复后数据文件已替换,需重启进程重新加载)
  // app.exit 不会触发 will-quit 的 preventDefault 循环,与 activate 分支同模式
  handleIpc(IPC.IPC_SYS_RESTART_APP, async (e) => {
    // 仅网关确认的 loopback web-admin 可执行恢复备份后的重启；普通远程 WebUI 仍拒绝。
    if (isWebUiInvokeEvent(e) && !isLoopbackWebAdminEvent(e)) {
      return webUiNativeDenied({ success: false })
    }
    app.relaunch()
    app.exit(0)
    return { success: true }
  })

  // 出厂重置: 清空班级/学生/对话/成绩/记忆/密钥/设置。调用方随后 relaunch。
  handleIpc(
    IPC.IPC_SYS_FACTORY_RESET,
    async (e) => {
      if (isWebUiNativeDeniedEvent(e)) return webUiNativeDenied({ success: false })
      await factoryResetAll()
      invalidateSettingsGetCache()
      return { success: true }
    },
    (msg) => ({ success: false, error: msg }),
  )

  // 读取文件内容 — 用于 ChatPage 文件上传
  // 安全限制:
  //   1. 文件大小上限 10MB (避免内存爆炸; metaOnly 不受此限 — 只 stat 不读内容)
  //   2. 路径 sanitize (拒绝 null bytes 和 .. 路径段,防穿越)
  //   3. 自动推断 MIME 类型
  // P0-3(09-13 深查 C1): 新增 opts.metaOnly — 只返回元信息不读内容。
  //   此前二进制附件(pdf/照片/zip)上传时渲染层拿不到大小硬编码 0,
  //   发给模型的附件标注 "(0.0KB)" → 模型不信任元信息满盘找文件(实测 20+ 次 list_dir)。
  handleIpc(IPC.IPC_SYS_READ_FILE, async (e, filePath: string, opts?: { metaOnly?: boolean }) => {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      return { success: false, error: 'filePath must be a non-empty string' }
    }
    // NUL/遍历统一守卫(H-2: dialog 选出的规范化绝对路径,仅拒 .. 独立路径段)
    const pathErr = validatePathSafety(filePath, { field: 'filePath', segmentTraversal: true })
    if (pathErr) return { success: false, error: pathErr }
    // W1.2 TODO(access-policy/handle): sys:read-file 需分类为 business-write，
    // 否则 teacher 会在进入本 handler 前被拒。此处仍只接受 opaque fileId
    // 或严格上传根路径；桌面选择句柄不适用于 WebUI。
    const opaque = isOpaqueFileId(filePath)
    let readablePath: string
    let displayName = path.basename(filePath)
    try {
      if (opaque) {
        if (!isWebUiInvokeEvent(e)) throw new Error('fileId is only available to WebUI')
        const uploaded = await resolveUploadedFile(filePath, {
          ownerClientId: webUiOwner(e),
          uploadsDir: getWebUploadsDir(e),
        })
        readablePath = uploaded.path
        displayName = uploaded.name
      } else {
        if (isWebUiInvokeEvent(e)) throw new Error('WebUI file reads require an opaque fileId')
        readablePath = await resolveReadableFile(filePath)
      }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
    // WebUI 成功响应不回传主机绝对路径；opaque fileId 原样返回。
    const responsePath = isWebUiInvokeEvent(e) ? (opaque ? filePath : undefined) : readablePath
    // R136 优化: 使用异步 fs API 避免阻塞主进程事件循环
    // (原 statSync + readFileSync 在读取大文件时会卡住所有并发 IPC)
    // 同一 FileHandle 完成 stat 与 read，避免路径在两次系统调用之间被替换。
    const file = await fsp.open(readablePath, 'r')
    try {
      const stats = await file.stat()
      if (!stats.isFile()) {
        throw new Error(`Not a regular file: ${filePath}`)
      }
      const ext = path.extname(readablePath).toLowerCase()
      // 简单 MIME 推断
      const MIME_MAP: Record<string, string> = {
        '.txt': 'text/plain',
        '.md': 'text/markdown',
        '.json': 'application/json',
        '.yaml': 'text/yaml',
        '.yml': 'text/yaml',
        '.csv': 'text/csv',
        '.html': 'text/html',
        '.htm': 'text/html',
        '.xml': 'text/xml',
        '.js': 'text/javascript',
        '.ts': 'text/typescript',
        '.tsx': 'text/typescript',
        '.jsx': 'text/javascript',
        '.py': 'text/x-python',
        '.rs': 'text/x-rust',
        '.go': 'text/x-go',
        '.java': 'text/x-java',
        '.c': 'text/x-c',
        '.cpp': 'text/x-c++',
        '.h': 'text/x-c',
        '.sh': 'text/x-shellscript',
        '.sql': 'text/x-sql',
        '.log': 'text/plain',
        '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        '.xls': 'application/vnd.ms-excel',
        '.pdf': 'application/pdf',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.svg': 'image/svg+xml',
        '.webp': 'image/webp',
      }
      const mimeType = MIME_MAP[ext] || 'application/octet-stream'
      if (opts?.metaOnly) {
        return {
          success: true,
          path: responsePath,
          name: displayName,
          size: stats.size,
          mimeType,
        }
      }
      const MAX_SIZE = 10 * 1024 * 1024 // 10MB
      if (stats.size > MAX_SIZE) {
        throw new Error(`File too large: ${stats.size} bytes (max ${MAX_SIZE})`)
      }
      const isText = mimeType.startsWith('text/') || mimeType === 'application/json'
      const isBinary = !isText
      if (isBinary) {
        // 二进制文件:返回 base64 编码
        const buf = await file.readFile()
        return {
          success: true,
          path: responsePath,
          name: displayName,
          size: stats.size,
          mimeType,
          encoding: 'base64',
          content: buf.toString('base64'),
        }
      }
      // 文本文件:返回 utf-8 字符串
      const content = await file.readFile('utf-8')
      return {
        success: true,
        path: responsePath,
        name: displayName,
        size: stats.size,
        mimeType,
        encoding: 'utf-8',
        content,
      }
    } finally {
      await file.close()
    }
  })

  // 系统打印机清单(套打静默连打选设备用)
  handleIpc(IPC.IPC_SYS_LIST_PRINTERS, async (e) => {
    if (isWebUiNativeDeniedEvent(e)) return webUiNativeDenied({ success: false })
    const printers = await win.webContents.getPrintersAsync()
    return printers.map((p) => ({
      name: p.name,
      description: p.description,
      displayName: p.displayName,
    }))
  })

  // batch250:渲染层取状态等 keystore 加载落定——启动头几十毫秒里 getStatus() 的令牌可能还是空
  // 这四项是本地 Web 管理端的明确 Host 动作；open 浏览器也只对 loopback web-admin 放开，
  // 远程手机/native-device 仍不得操纵主机浏览器或令牌。
  const deniedUnlessLoopbackWebAdmin = (e: unknown): boolean =>
    isWebUiInvokeEvent(e) && !isLoopbackWebAdminEvent(e)
  handleIpc(IPC.IPC_SYS_WEBUI_STATUS, async (e) => {
    if (deniedUnlessLoopbackWebAdmin(e)) return webUiNativeDenied({ listening: false })
    return webUiService.getStatusWhenReady()
  })
  handleIpc(IPC.IPC_SYS_WEBUI_OPEN, async (e) => {
    if (deniedUnlessLoopbackWebAdmin(e)) return webUiNativeDenied({ success: false })
    return await webUiService.openInBrowser()
  })
  handleIpc(IPC.IPC_SYS_WEBUI_REGEN_TOKEN, async (e) => {
    if (deniedUnlessLoopbackWebAdmin(e)) return webUiNativeDenied({ success: false })
    return await webUiService.regenerateToken()
  })

  console.log('[IPC] System handlers registered')
}
