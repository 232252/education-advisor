// =============================================================
// WebUI 浏览器上传 — 落盘到主机暂存目录,供 Agent 工具用绝对路径
// 聊天/花名册/批改在浏览器里选出的文件必须先到这台电脑上,
// 否则 read_excel / eaa_grading_from_files 看不到手机/另一台电脑的文件。
//
// 暂存目录的约定:这里的文件只留 UPLOAD_RETENTION_DAYS 天,之后按修改时间清掉
// (与渠道附件共用 utils/prune-old-files)。要长期用的内容必须自己拷走,不能只存这里的路径 ——
// 目前唯一的例外是网页版里选的 WebUI 证书/私钥(路径存在设置里),
// 网关启动时把它们放进保留名单(GatewayOptions.protectedUploads)。
// =============================================================

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import path from 'node:path'
import { pruneOldFiles } from '../../utils/prune-old-files'

/** 上传体量上限: 对齐 zip 导入 200MB 总量口径(50 页扫描 PDF 不在入口就被 413) */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024
/** 暂存文件保留天数:与渠道收到的附件同口径 */
export const UPLOAD_RETENTION_DAYS = 7
/** 同时在收的上传个数:超出不排队、不读正文,直接 503(客户端稍后重试) */
export const MAX_CONCURRENT_UPLOADS = 4
/** 两次清理之间的最小间隔:网关启动必扫一次,之后收完文件顺手扫 */
export const UPLOAD_PRUNE_INTERVAL_MS = 60 * 60 * 1000
const MAX_NAME_CHARS = 120
/** 没收完的半截文件的前缀;收完改名成正式文件 */
const PART_PREFIX = '.part-'

export type UploadOk = { ok: true; path: string; name: string; size: number }
export type UploadFail = { ok: false; status: number; error: string }
export type UploadResult = UploadOk | UploadFail

export function headerValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? ''
  return value ?? ''
}

function tooLargeMessage(maxBytes: number): string {
  return `file too large (max ${maxBytes} bytes)`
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

type UploadTarget = { ok: true; path: string; name: string } | { ok: false; error: string }

/** 算出正式文件的落点(时间戳 + 随机段 + 清洗后的原名) */
function reserveUploadPath(uploadsDir: string, originalName: string): UploadTarget {
  const safeName = sanitizeUploadFilename(originalName)
  const destName = `${Date.now()}-${randomBytes(4).toString('hex')}-${safeName}`
  const dest = path.join(uploadsDir, destName)
  // 防御性兜底: 即便上游清洗失效,也拒绝写出暂存目录之外
  const root = path.resolve(uploadsDir)
  const resolved = path.resolve(dest)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return { ok: false, error: 'invalid filename' }
  }
  return { ok: true, path: dest, name: safeName }
}

type Pumped = { ok: true; size: number } | { ok: false; status: 400 | 413; error: string }

/**
 * 把请求体边收边写进 partFile(盘写不过来就让请求流停下,不往内存里堆);
 * Promise 落定时写流已经关闭——Windows 上文件还开着时删不掉。
 * - 实际字节超过 maxBytes:停读、回 413。这里不销毁请求:调用方还要写响应,
 *   销毁了套接字,客户端只能看到「连接被重置」看不到 413。
 * - 客户端中止(只发 close,没有 end/error):回 400。
 * - 盘写不进去(空间满/被占用):reject,由网关回 500。
 */
function pumpBodyToFile(req: IncomingMessage, partFile: string, maxBytes: number): Promise<Pumped> {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(partFile, { flags: 'wx', mode: 0o600 })
    let size = 0
    let settled = false
    let writeError: Error | null = null
    const detach = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onAbort)
      req.off('close', onClose)
    }
    const settleAfterClose = (result: Pumped) => {
      if (settled) return
      settled = true
      detach()
      out.once('close', () => resolve(result))
      out.destroy()
    }
    const onData = (chunk: Buffer | string) => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.length
      if (size > maxBytes) {
        req.pause()
        settleAfterClose({ ok: false, status: 413, error: 'too large' })
        return
      }
      if (!out.write(buf)) {
        req.pause()
        out.once('drain', () => {
          if (!settled) req.resume()
        })
      }
    }
    const onEnd = () => {
      out.end()
    }
    const onError = (err: Error) => {
      settleAfterClose({ ok: false, status: 400, error: err.message })
    }
    // 防呆: 客户端中止可能只发 close/aborted(无 end/error),
    // 不监听则 Promise 永不落定,请求挂起泄漏。
    const onAbort = () => settleAfterClose({ ok: false, status: 400, error: 'upload aborted' })
    const onClose = () => {
      if (!req.readableEnded) onAbort()
    }
    out.on('error', (err) => {
      writeError = err
    })
    out.on('close', () => {
      if (settled) return // settleAfterClose 自己挂的那次收尾
      settled = true
      detach()
      if (writeError) reject(writeError)
      else resolve({ ok: true, size })
    })
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAbort)
    req.on('close', onClose)
  })
}

export interface UploadLimits {
  /** 默认 MAX_UPLOAD_BYTES;测试用它把上限调小,小正文就能走到超限路径 */
  maxBytes?: number
}

/**
 * 从已鉴权的 POST /upload 读正文并落盘:边收边写半截文件,收完改名成正式文件。
 * 半截文件只在收的过程中存在——超限、中止、空正文都会删掉。
 */
export async function receiveUpload(
  req: IncomingMessage,
  uploadsDir: string,
  limits: UploadLimits = {},
): Promise<UploadResult> {
  const maxBytes = limits.maxBytes ?? MAX_UPLOAD_BYTES
  const declared = Number(headerValue(req.headers['content-length']) || '0')
  if (Number.isFinite(declared) && declared > maxBytes) {
    // 不读正文:网关的 413 响应带 Connection: close,连接随响应关闭
    return { ok: false, status: 413, error: tooLargeMessage(maxBytes) }
  }
  await fsp.mkdir(uploadsDir, { recursive: true })
  const partFile = path.join(uploadsDir, `${PART_PREFIX}${randomBytes(8).toString('hex')}`)
  try {
    const pumped = await pumpBodyToFile(req, partFile, maxBytes)
    if (!pumped.ok) {
      return {
        ok: false,
        status: pumped.status,
        error: pumped.status === 413 ? tooLargeMessage(maxBytes) : pumped.error,
      }
    }
    if (pumped.size === 0) {
      return { ok: false, status: 400, error: 'empty body' }
    }
    const target = reserveUploadPath(
      uploadsDir,
      headerValue(req.headers['x-filename']) || 'upload.bin',
    )
    if (!target.ok) return { ok: false, status: 400, error: target.error }
    await fsp.rename(partFile, target.path)
    return { ok: true, path: target.path, name: target.name, size: pumped.size }
  } finally {
    // 没走到改名那一步(超限 / 中止 / 空正文 / 改名失败 / 盘写失败)就把半截文件删掉;
    // 改名成功后这个路径已不存在,force 让它静默。
    await fsp.rm(partFile, { force: true })
  }
}

export interface UploadSlots {
  /** 占一个收件名额;满了返回 false(不排队:排队的正文要么占内存要么占盘) */
  tryAcquire: () => boolean
  release: () => void
}

/** 同时在收的上传名额 */
export function createUploadSlots(limit = MAX_CONCURRENT_UPLOADS): UploadSlots {
  let active = 0
  return {
    tryAcquire: () => {
      if (active >= limit) return false
      active += 1
      return true
    },
    release: () => {
      active = Math.max(0, active - 1)
    },
  }
}

/** 暂存目录清理器:网关启动必扫一次(force),之后离上次清理满间隔才扫 */
export function createUploadPruner(uploadsDir: string, intervalMs = UPLOAD_PRUNE_INTERVAL_MS) {
  let lastSweepAt = Number.NEGATIVE_INFINITY
  return {
    /** keep:不许删的文件(绝对路径) */
    async sweep(keep: Iterable<string> = [], force = false): Promise<void> {
      if (!force && Date.now() - lastSweepAt < intervalMs) return
      lastSweepAt = Date.now()
      await pruneOldFiles(uploadsDir, UPLOAD_RETENTION_DAYS, { keep })
    },
  }
}
