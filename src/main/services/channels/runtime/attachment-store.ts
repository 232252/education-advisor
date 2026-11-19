// =============================================================
// channels/runtime/attachment-store — 附件落盘通用件(清洗/写盘/过期清理)
// (M2 从 feishu-bot/file-receive.ts 拆出的平台无关部分)
// 渠道差异(飞书 file_key 下载 / 钉钉 downloadCode 两跳 / 企微 aeskey 解密)
// 留在各 Adapter;这里只管"拿到字节后怎么安全落盘"。
// =============================================================

import { randomUUID } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { truncateUtf16Safe } from '@shared/text-truncate'
import { log } from '../../../utils/logger'

/** 保存成功的附件信息 */
export interface SavedAttachment {
  /** 原始文件名(显示用) */
  name: string
  /** 本机绝对路径(Agent 按此读取) */
  path: string
  bytes: number
}

/** 文件名清洗:去路径分隔符/非法字符/控制符,限长,兜底 "file" */
export function sanitizeFileName(name: string): string {
  const cleaned = name
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 有意清洗控制字符
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    // batch101: bidi/零宽字符剥除 — U+202E 可伪装扩展名(evil‮gpj.exe
    // 显示为 exe.jpg),C0 已剥但 bidi 漏网(与 webui/upload 同口径)。
    .replace(/[\u202A-\u202E\u2066-\u2069\u200B-\u200F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'file'
  // 防呆: 截断可能重新引入尾点/空格(Windows 非法),截断后再清洗一次
  // batch96: 码点安全截断 — 原 slice(0,80) 恰劈 emoji 代理对致文件名损坏
  if (cleaned.length <= 80) return cleaned
  // batch134: 超长名保留扩展名 — 原整体截断砍掉 .xlsx,下游 read_excel/
  // 批改按扩展名分派失败(webui/upload batch89 同型)。截断只作用主名,
  // 扩展名 >16 单元视为无扩展名防吃满预算。
  const dot = cleaned.lastIndexOf('.')
  const ext = dot > 0 ? cleaned.slice(dot) : ''
  if (ext && ext.length <= 16) {
    const stem = truncateUtf16Safe(cleaned.slice(0, dot), 80 - ext.length)
    return (stem.replace(/[. ]+$/g, '') || 'file') + ext
  }
  return truncateUtf16Safe(cleaned, 80).replace(/[. ]+$/g, '') || 'file'
}

/**
 * 在目标目录内拼接安全文件名,并做根目录边界校验:
 * 拼接结果必须仍位于 dir 之下(防 ../ 路径穿越;文件名已清洗,此处双保险)。
 */
export function joinWithinDir(dir: string, fileName: string): string | null {
  const root = path.resolve(dir)
  const target = path.resolve(root, fileName)
  if (target !== root && target.startsWith(root + path.sep)) return target
  return null
}

/** 人类可读的字节数 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * 把已下载的附件字节安全落盘(时间戳前缀防重名覆盖)。
 * 永不抛错:失败返回 { ok:false, error } 由调用方在回复中告知用户。
 */
export async function writeAttachmentBytes(opts: {
  bytes: Uint8Array
  /** 原始文件名(清洗后保存);缺省用 kind-时间戳.bin */
  fileName?: string
  kind: 'file' | 'image' | 'video' | 'audio'
  dir: string
  /** 日志作用域(渠道 id) */
  logScope?: string
}): Promise<{ ok: true; saved: SavedAttachment } | { ok: false; error: string }> {
  const scope = opts.logScope ?? 'channel'
  const displayName = opts.fileName ?? (opts.kind === 'image' ? '图片' : '文件')
  try {
    await fsp.mkdir(opts.dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
    const safeName = sanitizeFileName(opts.fileName ?? `${opts.kind}-${stamp}.bin`)
    // 防呆: 秒级时间戳不足以区分同秒同名附件(批量收图),加随机段保证唯一
    const unique = randomUUID().slice(0, 8)
    const full = joinWithinDir(opts.dir, `${stamp}_${unique}_${safeName}`)
    if (!full) {
      return { ok: false, error: `《${displayName}》文件名不合法` }
    }
    await fsp.writeFile(full, opts.bytes)
    log('info', scope, `attachment saved: ${full} (${opts.bytes.byteLength} bytes)`)
    return { ok: true, saved: { name: safeName, path: full, bytes: opts.bytes.byteLength } }
  } catch (err) {
    log('error', scope, `save attachment failed: ${err}`)
    return { ok: false, error: `《${displayName}》保存到本地失败` }
  }
}

/** 清理过期接收文件(默认保留 7 天);失败静默 */
export async function cleanExpiredFiles(dir: string, retentionDays = 7): Promise<void> {
  try {
    const root = path.resolve(dir)
    const entries = await fsp.readdir(root)
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
    for (const entry of entries) {
      try {
        const full = joinWithinDir(root, entry)
        if (!full) continue
        const stat = await fsp.stat(full)
        if (stat.isFile() && stat.mtimeMs < cutoff) {
          await fsp.unlink(full)
        }
      } catch {
        /* 单个文件清理失败忽略 */
      }
    }
  } catch {
    /* 目录不存在等忽略 */
  }
}
