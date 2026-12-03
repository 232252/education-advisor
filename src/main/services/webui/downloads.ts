// =============================================================
// WebUI 受控下载 — 一次性 ticket、短 TTL、MIME 与安全 Content-Disposition
// pending ticket 可供 saveAs 先占位：renderer 把 download:<ticket> 传回
// handler，handler 写入隔离目录后 finalize；GET 时才流式发送并消费 ticket。
// 网关必须先完成 token/Origin/source 鉴权，再调用 serveDownload。
// =============================================================

import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fsp from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { resolveAppDataDir } from '../paths'
import { isPathWithin } from './file-plane'
import { securityHeaders } from './security'

const TICKET_BYTES = 32
export const DOWNLOAD_TICKET_TTL_MS = 10 * 60 * 1000
export const DOWNLOAD_REFERENCE_PREFIX = 'download:'

export interface DownloadInfo {
  ticket: string
  url: string
  filename: string
  mimeType: string
  expiresAt: number
}

interface DownloadEntry {
  ticket: string
  ownerClientId: string
  filename: string
  mimeType: string
  expiresAt: number
  state: 'pending' | 'ready'
  /** pending 的隔离输出路径；ready 的来源路径（不删除源文件）。 */
  filePath: string
  /** non-staged ready ticket 创建时 realpath 后的允许根；HEAD/GET 必须重新校验。 */
  allowedRoot?: string
  staged: boolean
  /** pending 文件存在时是否允许 HEAD/GET 自动就绪；敏感导出应关闭。 */
  autoReady: boolean
}

export interface DownloadServiceOptions {
  rootDir: string
  ttlMs?: number
  now?: () => number
}

const MIME_TYPES: Record<string, string> = {
  '.zip': 'application/zip',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.pdf': 'application/pdf',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

export function mimeForDownload(filename: string): string {
  return MIME_TYPES[path.extname(filename).toLowerCase()] || 'application/octet-stream'
}

/** 仅保留安全文件名；ASCII 回退用于 filename=，Unicode 用 filename*=UTF-8''。 */
export function safeDownloadFilename(raw: string): string {
  const stripped = raw
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 有意清洗控制字符
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[/\\]/g, '_')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
  return (stripped || 'download.bin').slice(0, 180)
}

export function contentDisposition(filename: string): string {
  const safe = safeDownloadFilename(filename)
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`
}

export function isDownloadReference(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(DOWNLOAD_REFERENCE_PREFIX)
}

export function downloadTicketOf(value: string): string {
  return isDownloadReference(value) ? value.slice(DOWNLOAD_REFERENCE_PREFIX.length) : ''
}

export class DownloadService {
  private readonly entries = new Map<string, DownloadEntry>()
  private readonly rootDir: string
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(options: DownloadServiceOptions) {
    this.rootDir = path.resolve(options.rootDir)
    this.ttlMs = options.ttlMs ?? DOWNLOAD_TICKET_TTL_MS
    this.now = options.now ?? Date.now
  }

  private prune(): void {
    const now = this.now()
    for (const [ticket, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(ticket)
        if (entry.staged) void fsp.rm(entry.filePath, { force: true }).catch(() => {})
      }
    }
  }

  private info(entry: DownloadEntry): DownloadInfo {
    return {
      ticket: entry.ticket,
      url: `/download?ticket=${encodeURIComponent(entry.ticket)}`,
      filename: entry.filename,
      mimeType: entry.mimeType,
      expiresAt: entry.expiresAt,
    }
  }

  /** 先创建 pending ticket；返回 opaque reference，绝不返回 rootDir/filePath。 */
  async create(input: {
    filename: string
    ownerClientId: string
    mimeType?: string
    autoReady?: boolean
  }): Promise<{
    reference: string
    download: DownloadInfo
  }> {
    if (!input.ownerClientId) throw new Error('ownerClientId required')
    this.prune()
    await fsp.mkdir(this.rootDir, { recursive: true, mode: 0o700 })
    const ticket = randomBytes(TICKET_BYTES).toString('base64url')
    const filename = safeDownloadFilename(input.filename)
    const filePath = path.join(this.rootDir, `.pending-${randomBytes(12).toString('hex')}`)
    const entry: DownloadEntry = {
      ticket,
      ownerClientId: input.ownerClientId,
      filename,
      mimeType: input.mimeType || mimeForDownload(filename),
      expiresAt: this.now() + this.ttlMs,
      state: 'pending',
      filePath,
      staged: true,
      autoReady: input.autoReady !== false,
    }
    this.entries.set(ticket, entry)
    return { reference: DOWNLOAD_REFERENCE_PREFIX + ticket, download: this.info(entry) }
  }

  /** 为已有受控文件创建 ready ticket；源文件不会被删除。 */
  async createForFile(input: {
    absolutePath: string
    rootDir: string
    filename?: string
    ownerClientId: string
    mimeType?: string
  }): Promise<DownloadInfo> {
    if (!input.ownerClientId) throw new Error('ownerClientId required')
    if (!path.isAbsolute(input.absolutePath) || !path.isAbsolute(input.rootDir)) {
      throw new Error('download roots must be absolute paths')
    }
    this.prune()
    const realRoot = await fsp.realpath(input.rootDir)
    const realPath = await fsp.realpath(input.absolutePath)
    if (!isPathWithin(realRoot, realPath))
      throw new Error('download file is outside its allowed root')
    const stat = await fsp.stat(realPath)
    if (!stat.isFile()) throw new Error('not a regular file')
    const ticket = randomBytes(TICKET_BYTES).toString('base64url')
    const filename = safeDownloadFilename(input.filename || path.basename(realPath))
    const entry: DownloadEntry = {
      ticket,
      ownerClientId: input.ownerClientId,
      filename,
      mimeType: input.mimeType || mimeForDownload(filename),
      expiresAt: this.now() + this.ttlMs,
      state: 'ready',
      filePath: realPath,
      allowedRoot: realRoot,
      staged: false,
      autoReady: true,
    }
    this.entries.set(ticket, entry)
    return this.info(entry)
  }

  /** handler 把 saveAs 的 opaque reference 解析为隔离输出路径。 */
  resolveDestination(reference: string, ownerClientId: string): string {
    const ticket = downloadTicketOf(reference)
    const entry = this.entries.get(ticket)
    if (!entry || entry.expiresAt <= this.now())
      throw new Error('download ticket not found or expired')
    if (entry.ownerClientId !== ownerClientId) throw new Error('download ticket access denied')
    if (entry.state !== 'pending') throw new Error('download ticket is not writable')
    const resolved = path.resolve(entry.filePath)
    if (!isPathWithin(this.rootDir, resolved)) throw new Error('download path boundary denied')
    return resolved
  }

  /** 敏感导出在写文件前调用：禁止 pending 文件被 HEAD/GET 提前消费。 */
  requireFinalize(reference: string, ownerClientId: string): void {
    const ticket = downloadTicketOf(reference)
    const entry = this.entries.get(ticket)
    if (!entry || entry.expiresAt <= this.now())
      throw new Error('download ticket not found or expired')
    if (entry.ownerClientId !== ownerClientId) throw new Error('download ticket access denied')
    if (entry.state !== 'pending') throw new Error('download ticket is not writable')
    entry.autoReady = false
  }

  /** 内容写入后标记 ready；允许 saveAs 的通用调用方在首次 GET 时自动完成。 */
  async finalize(
    reference: string,
    ownerClientId: string,
    authorize?: () => boolean,
  ): Promise<DownloadInfo> {
    const ticket = downloadTicketOf(reference)
    const entry = this.entries.get(ticket)
    if (!entry || entry.expiresAt <= this.now())
      throw new Error('download ticket not found or expired')
    if (entry.ownerClientId !== ownerClientId) throw new Error('download ticket access denied')
    if (entry.state === 'ready') {
      if (authorize && !authorize()) throw new Error('download authorization changed')
      return this.info(entry)
    }
    const realRoot = await fsp.realpath(this.rootDir)
    const realPath = await fsp.realpath(entry.filePath)
    if (!isPathWithin(realRoot, realPath)) throw new Error('download path boundary denied')
    const stat = await fsp.stat(realPath)
    if (!stat.isFile()) throw new Error('not a regular file')
    if (authorize && !authorize()) throw new Error('download authorization changed')
    entry.filePath = realPath
    entry.state = 'ready'
    return this.info(entry)
  }

  cancel(reference: string, ownerClientId: string): void {
    const ticket = downloadTicketOf(reference)
    const entry = this.entries.get(ticket)
    if (!entry || entry.ownerClientId !== ownerClientId) return
    this.entries.delete(ticket)
    if (entry.staged) void fsp.rm(entry.filePath, { force: true }).catch(() => {})
  }

  private consume(ticket: string): DownloadEntry | undefined {
    this.prune()
    const entry = this.entries.get(ticket)
    if (!entry || entry.expiresAt <= this.now()) return undefined
    // 在写响应头前消费，重复/并发 GET 都不能重放。
    this.entries.delete(ticket)
    return entry
  }

  private async resolveEntryFile(
    entry: DownloadEntry,
  ): Promise<{ realPath: string; size: number }> {
    const realRoot = entry.staged ? await fsp.realpath(this.rootDir) : entry.allowedRoot
    if (!realRoot) throw new Error('download allowed root missing')
    const realPath = await fsp.realpath(entry.filePath)
    if (!isPathWithin(realRoot, realPath)) throw new Error('download path boundary denied')
    const stat = await fsp.stat(realPath)
    if (!stat.isFile()) throw new Error('not a regular file')
    return { realPath, size: stat.size }
  }

  /**
   * 网关鉴权后调用。pending 且文件已存在时自动 ready（兼容通用 saveAs 调用方）；
   * 尚未写出返回 409，renderer 的 saveAs 后台轮询会继续等待。
   */
  async serve(
    ticket: string,
    req: IncomingMessage,
    res: ServerResponse,
    ownerClientId?: string,
  ): Promise<number> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' })
      res.end()
      return 405
    }
    let entry = this.entries.get(ticket)
    if (!entry || entry.expiresAt <= this.now()) {
      this.prune()
      res.writeHead(404, { 'Cache-Control': 'no-store' })
      res.end('download ticket not found or expired')
      return 404
    }
    if (ownerClientId && entry.ownerClientId !== ownerClientId) {
      res.writeHead(403, { 'Cache-Control': 'no-store' })
      res.end('download ticket access denied')
      return 403
    }
    if (entry.state === 'pending') {
      if (!entry.autoReady) {
        res.writeHead(409, { 'Cache-Control': 'no-store', 'Retry-After': '1' })
        res.end('download is not ready')
        return 409
      }
      try {
        await fsp.stat(entry.filePath)
        if (entry.state !== 'pending' || !entry.autoReady) {
          res.writeHead(409, { 'Cache-Control': 'no-store', 'Retry-After': '1' })
          res.end('download is not ready')
          return 409
        }
        entry.state = 'ready'
      } catch {
        res.writeHead(409, { 'Cache-Control': 'no-store', 'Retry-After': '1' })
        res.end('download is not ready')
        return 409
      }
    }
    if (req.method === 'HEAD') {
      try {
        const { size } = await this.resolveEntryFile(entry)
        res.writeHead(200, {
          'Content-Type': entry.mimeType,
          'Content-Disposition': contentDisposition(entry.filename),
          'Content-Length': size,
          ...securityHeaders(),
        })
        res.end()
        return 200
      } catch {
        res.writeHead(404, { 'Cache-Control': 'no-store' })
        res.end()
        return 404
      }
    }
    entry = this.consume(ticket)
    if (!entry) {
      res.writeHead(404, { 'Cache-Control': 'no-store' })
      res.end('download ticket not found or expired')
      return 404
    }
    try {
      const { realPath, size } = await this.resolveEntryFile(entry)
      res.writeHead(200, {
        'Content-Type': entry.mimeType,
        'Content-Disposition': contentDisposition(entry.filename),
        'Content-Length': size,
        ...securityHeaders(),
      })
      await new Promise<void>((resolve, reject) => {
        const stream = createReadStream(realPath)
        stream.on('error', reject)
        res.on('error', reject)
        stream.on('end', () => resolve())
        stream.pipe(res)
      })
      if (entry.staged) await fsp.rm(realPath, { force: true }).catch(() => {})
      return 200
    } catch {
      if (entry.staged) await fsp.rm(entry.filePath, { force: true }).catch(() => {})
      if (!res.headersSent) {
        res.writeHead(404, { 'Cache-Control': 'no-store' })
        res.end('download file unavailable')
        return 404
      }
      res.destroy()
      return 500
    }
  }

  async dispose(): Promise<void> {
    const staged = [...this.entries.values()]
      .filter((entry) => entry.staged)
      .map((entry) => entry.filePath)
    this.entries.clear()
    await Promise.all(staged.map((filePath) => fsp.rm(filePath, { force: true }).catch(() => {})))
  }
}

let singleton: DownloadService | undefined

export function getDownloadService(): DownloadService {
  singleton ??= new DownloadService({ rootDir: path.join(resolveAppDataDir(), 'webui-downloads') })
  return singleton
}
