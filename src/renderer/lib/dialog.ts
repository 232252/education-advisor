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
import { getWebUiClientId, isWebUiRuntime, readWebUiToken } from './runtime-env'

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

async function uploadBrowserFile(file: File): Promise<string> {
  const token = readWebUiToken()
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'X-Filename': encodeURIComponent(file.name),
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

async function pickViaBrowser(multiple: boolean, filters?: FileDialogFilter[]): Promise<string[]> {
  const files = await pickBrowserFiles({
    multiple,
    accept: acceptFromFilters(filters),
  })
  if (files.length === 0) return []
  const paths: string[] = []
  for (const file of files) {
    paths.push(await uploadBrowserFile(file))
  }
  return paths
}

/** 打开「选择文件」对话框,返回所选路径;取消或未选返回 null */
export async function pickFile(opts: OpenFileDialogOptions): Promise<string | null> {
  if (isWebUiRuntime()) {
    const paths = await pickViaBrowser(false, opts.filters)
    return paths[0] ?? null
  }
  const result = (await getAPI().sys.openDialog(opts)) as
    | { canceled: boolean; filePaths?: string[] }
    | undefined
  if (!result || result.canceled || !result.filePaths?.length) return null
  return result.filePaths[0]
}

/** 打开「多选文件」对话框,返回全部所选路径;取消返回空数组 */
export async function pickFiles(opts: OpenFileDialogOptions): Promise<string[]> {
  if (isWebUiRuntime()) {
    return pickViaBrowser(true, opts.filters)
  }
  const result = (await getAPI().sys.openDialog({
    ...opts,
    properties: [...(opts.properties ?? []), 'openFile', 'multiSelections'],
  })) as { canceled: boolean; filePaths?: string[] } | undefined
  if (!result || result.canceled || !result.filePaths?.length) return []
  return result.filePaths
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
