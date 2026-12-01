// =============================================================
// WebUI 文件平面 — renderer 只见 opaque fileId，主机路径只留在主进程
// upload / workspace 文件在注册时冻结 ownerClientId 与允许根；解析时再次
// 校验归属、TTL、lexical/realpath 边界，符号链接不能逃逸。
// =============================================================

import { randomBytes } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'

const FILE_ID_PREFIX = 'f_'
const FILE_ID_BYTES = 24
export const FILE_REFERENCE_TTL_MS = 7 * 24 * 60 * 60 * 1000

export interface FileReference {
  path: string
  name: string
  size: number
  kind: 'upload' | 'session'
}

interface FileReferenceEntry extends FileReference {
  ownerClientId: string
  rootDir: string
  expiresAt: number
}

const references = new Map<string, FileReferenceEntry>()

export function newFileId(): string {
  return FILE_ID_PREFIX + randomBytes(FILE_ID_BYTES).toString('base64url')
}

export function isOpaqueFileId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith(FILE_ID_PREFIX) &&
    value.length >= 20 &&
    value.length <= 128 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  )
}

export function isPathWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  )
}

function pruneExpired(now: number): void {
  for (const [id, entry] of references) {
    if (entry.expiresAt <= now) references.delete(id)
  }
}

async function validateRegistration(input: {
  fileId: string
  absolutePath: string
  rootDir: string
  ownerClientId: string
  name?: string
}): Promise<FileReference> {
  if (!isOpaqueFileId(input.fileId)) throw new Error('invalid fileId')
  if (!input.ownerClientId) throw new Error('ownerClientId required')
  if (!path.isAbsolute(input.absolutePath) || !path.isAbsolute(input.rootDir)) {
    throw new Error('file roots must be absolute paths')
  }
  if (references.has(input.fileId)) throw new Error('fileId already registered')

  const root = path.resolve(input.rootDir)
  const lexicalPath = path.resolve(input.absolutePath)
  if (!isPathWithin(root, lexicalPath)) throw new Error('file is outside its allowed root')

  const realRoot = await fsp.realpath(root)
  const realPath = await fsp.realpath(lexicalPath)
  if (!isPathWithin(realRoot, realPath)) throw new Error('file resolves outside its allowed root')
  const stat = await fsp.stat(realPath)
  if (!stat.isFile()) throw new Error('not a regular file')
  return {
    path: realPath,
    name: input.name || path.basename(realPath),
    size: stat.size,
    kind: 'upload',
  }
}

/** 上传网关在完成落盘后调用；不要把返回的主机 path 发给 renderer。 */
export async function registerUploadedFile(input: {
  fileId: string
  absolutePath: string
  ownerClientId: string
  uploadsDir: string
  name?: string
  size?: number
}): Promise<void> {
  const file = await validateRegistration({ ...input, rootDir: input.uploadsDir })
  references.set(input.fileId, {
    ...file,
    kind: 'upload',
    ownerClientId: input.ownerClientId,
    rootDir: path.resolve(input.uploadsDir),
    expiresAt: Date.now() + FILE_REFERENCE_TTL_MS,
  })
}

/** 会话文件使用同一 opaque 平面；rootDir 必须是该会话的受控工作目录。 */
export async function registerSessionFile(input: {
  fileId: string
  absolutePath: string
  rootDir: string
  ownerClientId: string
  name?: string
}): Promise<void> {
  const file = await validateRegistration(input)
  references.set(input.fileId, {
    ...file,
    kind: 'session',
    ownerClientId: input.ownerClientId,
    rootDir: path.resolve(input.rootDir),
    expiresAt: Date.now() + FILE_REFERENCE_TTL_MS,
  })
}

export interface FileReferenceContext {
  ownerClientId: string
  /** 上传解析额外核对调用方配置的根，避免注册根被误用。 */
  uploadsDir?: string
  now?: () => number
}

/** 仅服务端调用。返回的主机路径不得进入 IPC/HTTP 响应。 */
export async function resolveFileReference(
  fileId: string,
  context: FileReferenceContext,
): Promise<FileReference> {
  if (!isOpaqueFileId(fileId)) throw new Error('invalid fileId')
  if (!context.ownerClientId) throw new Error('ownerClientId required')
  const now = context.now?.() ?? Date.now()
  pruneExpired(now)
  const entry = references.get(fileId)
  if (!entry || entry.expiresAt <= now) throw new Error('fileId not found or expired')
  if (entry.ownerClientId !== context.ownerClientId) throw new Error('fileId access denied')
  if (entry.kind === 'upload') {
    if (!context.uploadsDir) throw new Error('uploadsDir required')
    if (path.resolve(context.uploadsDir) !== entry.rootDir) {
      throw new Error('upload root mismatch')
    }
  }

  // 注册后文件可能被替换为符号链接；读取前再走一次 realpath 与边界检查。
  const realRoot = await fsp.realpath(entry.rootDir)
  const realPath = await fsp.realpath(entry.path)
  if (!isPathWithin(realRoot, realPath)) throw new Error('file resolves outside its allowed root')
  const stat = await fsp.stat(realPath)
  if (!stat.isFile()) throw new Error('not a regular file')
  return { path: realPath, name: entry.name, size: stat.size, kind: entry.kind }
}

/** W1.3/上传网关兼容入口。 */
export async function resolveUploadedFile(
  fileId: string,
  context: { ownerClientId: string; uploadsDir: string; now?: () => number },
): Promise<{ path: string; name: string; size: number }> {
  const file = await resolveFileReference(fileId, context)
  if (file.kind !== 'upload') throw new Error('not an uploaded file')
  return file
}
