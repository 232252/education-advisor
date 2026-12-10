// =============================================================
// dialog — 系统文件对话框包装
//
// 桌面: sys.openDialog / saveDialog。
// 浏览器 WebUI: 本机 <input type="file"> 选出文件后 POST /upload 落到
// 主机暂存目录，只返回 opaque fileId（Agent/readFile 在主进程解析）。
// 不能走 Electron showOpenDialog — 那会在跑应用的电脑上弹框,手机选不到。
// =============================================================

import type { WebDownloadInfo } from '@shared/api/sys'
import { t } from '../i18n'
import { getAPI } from './ipc-client'
import { isControlledDownloadPath, remoteBasePath } from './remote-transport'
import { getWebUiClientId, hasWebUiCapability, isWebUiRuntime, readWebUiToken } from './runtime-env'

interface FileDialogFilter {
  name: string
  extensions: string[]
}

interface OpenFileDialogOptions {
  title?: string
  filters?: FileDialogFilter[]
  properties?: string[]
}

interface SaveFileDialogOptions {
  title?: string
  defaultPath?: string
  filters?: FileDialogFilter[]
}

export function acceptFromFilters(filters?: FileDialogFilter[]): string {
  if (!filters?.length) return ''
  const exts = filters.flatMap((f) => f.extensions)
  if (exts.includes('*')) return ''
  return exts
    .filter((e) => e && e !== '*')
    .map((e) => (e.startsWith('.') ? e : `.${e}`))
    .join(',')
}

function pickBrowserFiles(opts: { multiple: boolean; accept: string }): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = opts.multiple
    if (opts.accept) input.accept = opts.accept
    input.style.display = 'none'
    let settled = false
    const finish = (files: File[]) => {
      if (settled) return
      settled = true
      window.removeEventListener('focus', onFocus)
      input.remove()
      resolve(files)
    }
    const onFocus = () => {
      window.setTimeout(() => {
        if (!settled) finish(Array.from(input.files ?? []))
      }, 800)
    }
    input.addEventListener('change', () => finish(Array.from(input.files ?? [])))
    input.addEventListener('cancel', () => finish([]))
    document.body.appendChild(input)
    input.click()
    window.addEventListener('focus', onFocus)
  })
}

/** 网关同时在收的上传到上限时回 503:稍等再发(File 可以原样重发),间隔逐次加倍 */
const UPLOAD_BUSY_RETRY_DELAYS_MS = [500, 1000, 2000, 4000]

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

async function uploadBrowserFile(file: File, name = file.name): Promise<string> {
  if (!isWebUiRuntime()) {
    // 拖进来 / 粘贴进来的文件只有内容、没有主机路径, 只能走上传通道; 不走桥的运行没有这条通道
    throw new Error(
      t('toast.chat.attachmentUnsupported', '当前环境不支持拖拽或粘贴文件，请用回形针选择文件'),
    )
  }
  const token = readWebUiToken()
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'X-Filename': encodeURIComponent(name),
    'X-EA-Client-Id': getWebUiClientId(),
  }
  if (token) headers['X-EA-Token'] = token
  for (let attempt = 0; ; attempt++) {
    const retryDelay = UPLOAD_BUSY_RETRY_DELAYS_MS[attempt]
    const res = await fetch(remoteBasePath('/upload'), {
      method: 'POST',
      headers,
      body: file,
      credentials: 'include',
    })
    if (res.status === 503 && retryDelay !== undefined) {
      // batch249:网关正忙(同时在收的上传已到上限)——两台设备同时传文件就会碰到。
      // 原实现一律当失败抛出;等一下再发就好。先把这次响应的正文放掉,连接才能回收。
      await res.body?.cancel().catch(() => {})
      await delay(retryDelay)
      continue
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      // 413:服务端文本是英文的「max N bytes」,教师看不懂要怎么办
      throw new Error(
        res.status === 413
          ? t(
              'toast.webui.uploadTooLarge',
              '文件太大：网页版单个文件最大 200 MB，请在运行应用的电脑上选择这个文件',
            )
          : text || `upload failed: ${res.status}`,
      )
    }
    const data = (await res.json()) as {
      success?: boolean
      fileId?: string
      path?: string
      error?: string
    }
    if (!data.success || !data.fileId) {
      // 旧网关若仍回传主机绝对路径，明确失败 rather than 把路径泄漏给 renderer。
      throw new Error(data.error || 'upload response missing opaque fileId')
    }
    return data.fileId
  }
}

/** 网页版上选出来并已上传的文件: fileId 交给主进程解析, name 是原文件名 */
interface UploadedFile {
  name: string
  fileId: string
}

/**
 * 把页面上已经拿到的文件(拖进来的、粘贴进来的)经同一条上传通道交给主进程(ADR 0023):
 * 与回形针选出来的一样只拿得到不透明 fileId。name 是显示名(粘贴的图片都叫 image.png, 由调用方另起)。
 */
export async function uploadBrowserFiles(
  items: readonly { file: File; name: string }[],
): Promise<UploadedFile[]> {
  const uploaded: UploadedFile[] = []
  for (const item of items) {
    uploaded.push({ name: item.name, fileId: await uploadBrowserFile(item.file, item.name) })
  }
  return uploaded
}

async function pickViaBrowser(
  multiple: boolean,
  filters?: FileDialogFilter[],
): Promise<UploadedFile[]> {
  const files = await pickBrowserFiles({
    multiple,
    accept: acceptFromFilters(filters),
  })
  if (files.length === 0) return []
  return uploadBrowserFiles(files.map((file) => ({ file, name: file.name })))
}

function baseName(filePath: string): string {
  const cut = filePath.split(/[\\/]/).pop()
  return cut && cut.length > 0 ? cut : filePath
}

/**
 * 选出来的、要交给主进程的文件。两种形态与主进程收的 GradingFileRef 同构, 原样放进调用即可:
 *   - 桌面(不走桥): { name, path } —— 系统对话框给的路径;
 *   - 网页版(手机、局域网浏览器, 以及同样走 Web 桥的桌面主窗口): { name, fileId } ——
 *     先上传, 拿到的是不透明 fileId, 不是主机路径。
 * name 永远是原文件名(「同名多页归成一份」靠它)。
 */
export type PickedFileRef = { name: string; path: string } | UploadedFile

/**
 * 选文件并返回文件引用(多选), 取消返回空数组。
 * 选出来的文件要交给主进程的(导入试卷 / 从样卷识别 / 母版标定…)一律用这个:
 * 网页版上它给的是 fileId, 主进程才认; 拿 pickFiles 的返回值当路径送会被拒。
 */
export async function pickFileRefs(opts: OpenFileDialogOptions): Promise<PickedFileRef[]> {
  if (isWebUiRuntime()) return pickViaBrowser(true, opts.filters)
  const result = (await getAPI().sys.openDialog({
    ...opts,
    properties: [...(opts.properties ?? []), 'openFile', 'multiSelections'],
  })) as { canceled: boolean; filePaths?: string[] } | undefined
  if (!result || result.canceled || !result.filePaths?.length) return []
  return result.filePaths.map((filePath) => ({ name: baseName(filePath), path: filePath }))
}

/**
 * 打开「选择文件」对话框,返回所选路径;取消或未选返回 null。
 * 注意: 网页版(含桌面主窗口)上返回的是上传得到的不透明 fileId, 不是主机路径 ——
 * 要交给主进程当文件用的, 请走 pickFileRefs。
 */
export async function pickFile(opts: OpenFileDialogOptions): Promise<string | null> {
  if (isWebUiRuntime()) {
    return (await pickViaBrowser(false, opts.filters))[0]?.fileId ?? null
  }
  const result = (await getAPI().sys.openDialog(opts)) as
    | { canceled: boolean; filePaths?: string[] }
    | undefined
  if (!result || result.canceled || !result.filePaths?.length) return null
  return result.filePaths[0]
}

/**
 * 打开「多选文件」对话框,返回全部所选路径;取消返回空数组。
 * 注意同 pickFile: 网页版(含桌面主窗口)上返回的是不透明 fileId, 要交给主进程当文件用的请走 pickFileRefs。
 */
export async function pickFiles(opts: OpenFileDialogOptions): Promise<string[]> {
  if (isWebUiRuntime()) {
    return (await pickViaBrowser(true, opts.filters)).map((file) => file.fileId)
  }
  const refs = await pickFileRefs(opts)
  return refs.map((ref) => ('path' in ref ? ref.path : ref.fileId))
}

/**
 * 打开「选文件夹」对话框,返回所选文件夹路径;取消返回 null。
 * 手机与局域网浏览器上没有选文件夹这回事(没有 native-device 能力): 不弹主机对话框,直接 null。
 * 桌面主窗口虽然也走 Web 桥,但它持有 native-device 能力 —— 照常弹系统的框。
 */
export async function pickFolder(opts?: { title?: string }): Promise<string | null> {
  if (isWebUiRuntime() && !hasWebUiCapability('native-device')) return null
  const result = (await getAPI().sys.openDialog({
    ...(opts ?? {}),
    properties: ['openDirectory'],
  })) as { canceled?: boolean; filePaths?: string[] } | undefined
  if (!result || result.canceled || !result.filePaths?.length) return null
  return result.filePaths[0]
}

/** 等待 handler 把 pending ticket 对应的文件写出，然后触发浏览器原生下载。 */
async function downloadWhenReady(download: WebDownloadInfo): Promise<void> {
  let url: URL
  try {
    url = new URL(download.url, window.location.origin)
  } catch {
    throw new Error('invalid download URL')
  }
  if (url.origin !== window.location.origin || !isControlledDownloadPath(url.pathname)) {
    throw new Error('untrusted download URL')
  }
  const pathname = remoteBasePath(url.pathname)
  // 本地模式保留 Host 返回的相对 URL,远程模式加 /app/<id> 前缀。
  const target = pathname === url.pathname ? download.url : `${pathname}${url.search}${url.hash}`
  const deadline = Date.now() + 9 * 60_000
  for (;;) {
    const headers: Record<string, string> = {}
    const token = readWebUiToken()
    if (token) headers['X-EA-Token'] = token
    const res = await fetch(target, { method: 'HEAD', headers, credentials: 'include' })
    if (res.status === 200) {
      const anchor = document.createElement('a')
      anchor.href = target
      anchor.download = download.filename
      anchor.style.display = 'none'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      return
    }
    if (res.status !== 409 || Date.now() >= deadline) {
      throw new Error(`download failed: ${res.status}`)
    }
    await delay(500)
  }
}

/** 打开「保存文件」对话框；WebUI 返回受控 pending download reference。 */
export async function saveAs(opts: SaveFileDialogOptions): Promise<string | null> {
  if (isWebUiRuntime()) {
    const result = (await getAPI().sys.saveDialog(opts)) as
      | { canceled?: boolean; filePath?: string; download?: WebDownloadInfo; error?: string }
      | undefined
    if (!result || result.canceled || !result.filePath || !result.download) {
      if (result?.error) throw new Error(result.error)
      return null
    }
    // 不阻塞调用方：它随后会 invoke 导出 handler 写文件。失败只记录，避免未处理拒绝。
    void downloadWhenReady(result.download).catch((err: unknown) => {
      console.error('[WebUI] download failed:', err)
    })
    return result.filePath
  }
  const result = (await getAPI().sys.saveDialog(opts)) as
    | { canceled: boolean; filePath?: string }
    | undefined
  if (!result || result.canceled || !result.filePath) return null
  return result.filePath
}
