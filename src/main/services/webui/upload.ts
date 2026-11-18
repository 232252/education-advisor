// =============================================================
// WebUI 浏览器上传 — 落盘到主机暂存目录,供 Agent 工具用绝对路径
// 聊天/花名册/批改在浏览器里选出的文件必须先到这台电脑上,
// 否则 read_excel / eaa_grading_from_files 看不到手机/另一台电脑的文件。
// =============================================================

import { randomBytes } from 'node:crypto'
import fsp from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import path from 'node:path'

/** 上传体量上限: 对齐 zip 导入 200MB 总量口径(50 页扫描 PDF 不在入口就被 413) */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024
const MAX_NAME_CHARS = 120

export type UploadOk = { ok: true; path: string; name: string; size: number }
export type UploadFail = { ok: false; status: number; error: string }
export type UploadResult = UploadOk | UploadFail

export function headerValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? ''
  return value ?? ''
}

/**
 * batch89: 按码点截断(不劈代理对),预算以 UTF-16 单元计与文件-system
 * 文件名长度口径一致;截断点落高代理时回退一格。
 */
function truncateCodePoints(text: string, maxUnits: number): string {
  if (text.length <= maxUnits) return text
  let end = maxUnits
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end -= 1 // 末尾是孤立高代理 → 回退
  return text.slice(0, end)
}

/** 只留文件名,去掉路径与 Windows 非法字符 */
export function sanitizeUploadFilename(raw: string): string {
  // batch101: C0 控制符(Windows 写盘失败)与 bidi/零宽字符(U+202E 扩展名
  // 伪装 evil‮gpj.exe 显示为 exe.jpg)一并剥除 — 原仅剥 \0。
  const stripInvisible = (s: string) =>
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 有意清洗控制字符
    s.replace(/[\u0000-\u001f\u202A-\u202E\u2066-\u2069\u200B-\u200F]/g, '')
  let name = stripInvisible(raw).trim()
  try {
    name = decodeURIComponent(name)
  } catch {
    /* 已是明文 */
  }
  // batch120: 解码后再剥一次 — 百分号编码的 bidi/控制符(%E2%80%AE/%00)
  // 原在解码前清洗被绕过,解码产物直达产物伪装扩展名/写盘异常。
  name = stripInvisible(name).replace(/[/\\]/g, '')
  const base = path.basename(name).replace(/[<>:"|?*]/g, '_')
  // batch100: 尾点/尾随空白一并剥除 — Windows CreateFile 落盘时剥尾点,
  // 'a.xlsx.' 实际落盘 'a.xlsx',与返回 path 不一致致下游 read_excel/批改 ENOENT。
  const cleaned = base.replace(/^\.+/, '').replace(/[.\s]+$/, '') || 'upload.bin'
  if (cleaned.length <= MAX_NAME_CHARS) return cleaned
  // batch89: 超长名保留扩展名 — 原 slice(0,120) 可砍掉 .xlsx,
  // 下游按扩展名分派(read_excel/批改)失败;截断只作用于主名部分。
  // 扩展名本身超长(>16 单元)视为无扩展名,防扩展名吃满预算。
  const dot = cleaned.lastIndexOf('.')
  const ext = dot > 0 ? cleaned.slice(dot) : ''
  if (ext && ext.length <= 16) {
    const stem = truncateCodePoints(cleaned.slice(0, dot), MAX_NAME_CHARS - ext.length)
    // batch125: 截断可能重新引入尾点/尾空格(主名内部点恰在边界) —
    // Windows CreateFile 剥尾点致落盘名与返回 path 不一致(batch100 同型)。
    return (stem.replace(/[.\s]+$/, '') || 'upload') + ext
  }
  return truncateCodePoints(cleaned, MAX_NAME_CHARS).replace(/[.\s]+$/, '') || 'upload.bin'
}

export async function saveUploadedBuffer(
  uploadsDir: string,
  originalName: string,
  buf: Buffer,
): Promise<UploadResult> {
  const safeName = sanitizeUploadFilename(originalName)
  await fsp.mkdir(uploadsDir, { recursive: true })
  const destName = `${Date.now()}-${randomBytes(4).toString('hex')}-${safeName}`
  const dest = path.join(uploadsDir, destName)
  // 防御性兜底: 即便上游清洗失效,也拒绝写出暂存目录之外
  const root = path.resolve(uploadsDir)
  const resolved = path.resolve(dest)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return { ok: false, status: 400, error: 'invalid filename' }
  }
  await fsp.writeFile(dest, buf)
  return { ok: true, path: dest, name: safeName, size: buf.length }
}

function readBodyLimited(req: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.length
      if (size > max) {
        req.off('data', onData)
        req.destroy()
        reject(Object.assign(new Error('too large'), { status: 413 }))
        return
      }
      chunks.push(buf)
    }
    req.on('data', onData)
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
    // 防呆: 客户端中止可能只发 close/aborted(无 end/error),
    // 不监听则 Promise 永不落定,请求挂起泄漏。
    const onAbort = () => {
      req.off('data', onData)
      reject(Object.assign(new Error('upload aborted'), { status: 400 }))
    }
    req.on('aborted', onAbort)
    req.on('close', () => {
      if (!req.readableEnded) onAbort()
    })
  })
}

/** 从已鉴权的 POST /upload 读正文并落盘 */
export async function receiveUpload(
  req: IncomingMessage,
  uploadsDir: string,
): Promise<UploadResult> {
  const declared = Number(headerValue(req.headers['content-length']) || '0')
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
    req.resume()
    return { ok: false, status: 413, error: `file too large (max ${MAX_UPLOAD_BYTES} bytes)` }
  }
  let buf: Buffer
  try {
    buf = await readBodyLimited(req, MAX_UPLOAD_BYTES)
  } catch (err) {
    const status = (err as { status?: number }).status
    if (status === 413) {
      return { ok: false, status: 413, error: `file too large (max ${MAX_UPLOAD_BYTES} bytes)` }
    }
    return { ok: false, status: 400, error: err instanceof Error ? err.message : 'read failed' }
  }
  if (buf.length === 0) {
    return { ok: false, status: 400, error: 'empty body' }
  }
  const original = headerValue(req.headers['x-filename']) || 'upload.bin'
  return saveUploadedBuffer(uploadsDir, original, buf)
}
