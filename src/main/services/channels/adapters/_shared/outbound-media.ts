// =============================================================
// _shared/outbound-media — 出站媒体:标记解析 + 来源守卫 + 带上限的字节读取
// (单一权威实现;QQ / 微信 / 飞书 / 元宝共用)
// =============================================================
// 出站文本里的 [IMAGE:…] / [FILE:…] 标记与 content.media 的 source 都来自
// **模型输出**,渠道会把该来源的内容发到会话(可能是多位家长/学生的群)。
// batch195/196 给文件工具建了「凭据/应用私有数据不得外发」的防护,但如果这里
// 不设防,同一份文件可以从渠道出站整条绕开。
//
// 契约:
//   - 本地来源:与文件读取工具同一口径(assertReadableTarget)——应用数据目录
//     (agent_outputs 除外)与常见凭据路径一律拒绝,教师普通目录照常;
//   - **本机抓取**的 URL:只允许公网 http(s)。回环/内网/链路本地地址、带账号
//     密码、非 http(s) 协议一律拒绝(否则模型可让渠道读本机 WebUI/云元数据后
//     把响应发到群里)。交给平台服务器去抓的 URL 只需 isHttpUrl 查协议。
//     残留风险:公网域名解析到内网地址(DNS 重绑定)不在此处覆盖。
// =============================================================

import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OutboundMediaRef } from '@shared/types'
import { errText } from '../../../../utils/err-text'
import { assertReadableTarget } from '../../../files/security'

const MARKER_RE = /\[(IMAGE|PHOTO|FILE|DOCUMENT)\s*:\s*([^\]]+)\]/gi

export interface ParsedOutboundMedia {
  cleanedText: string
  media: OutboundMediaRef[]
}

export function isHttpUrl(s: string): boolean {
  return /^https?:\/\//i.test(String(s ?? '').trim())
}

/**
 * 解析出站文本里的 [IMAGE:…] / [PHOTO:…] / [FILE:…] / [DOCUMENT:…] 标记。
 * @param opts.allowUrl false 时 http(s) 来源的标记**不**当作媒体(平台只能发本地
 *   文件时用),标记原样留在文本里 —— 否则整条回复会因无法处理而失败。
 */
export function parseOutboundMediaMarkers(
  text: string,
  opts: { allowUrl?: boolean } = {},
): ParsedOutboundMedia {
  const media: OutboundMediaRef[] = []
  const allowUrl = opts.allowUrl !== false
  const cleanedText = (text || '')
    .replace(MARKER_RE, (whole: string, kindRaw: string, targetRaw: string) => {
      const source = String(targetRaw || '').trim()
      if (!source) return ''
      if (!allowUrl && isHttpUrl(source)) return whole
      const kindUpper = String(kindRaw || '').toUpperCase()
      const isImage = kindUpper === 'IMAGE' || kindUpper === 'PHOTO'
      media.push({
        kind: isImage ? 'image' : 'file',
        source,
        fileName: path.basename(source.split('?')[0] || source) || undefined,
      })
      return ''
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { cleanedText, media }
}

/**
 * 校验并解析**本地**出站媒体来源,返回绝对路径。
 * 防呆: file:///C:/x 仅剥前缀会让 win32 path.resolve('/C:/x') 得 C:\C:\x,
 * file URL 走 fileURLToPath 正确解码(含盘符/百分号编码);裸路径原样 resolve。
 */
export function resolveOutboundLocalPath(source: string): string {
  const raw = String(source ?? '').trim()
  if (!raw) throw new Error('出站媒体来源为空')
  const resolved = /^file:\/\//i.test(raw) ? fileURLToPath(raw) : path.resolve(raw)
  try {
    assertReadableTarget(resolved)
  } catch (err) {
    throw new Error(`出站媒体被拒绝: ${errText(err)}`, { cause: err })
  }
  return resolved
}

/** 回环 / 内网 / 链路本地 / 组播保留地址。入参是 WHATWG URL 归一化后的 hostname。 */
function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0') return true
  // 单标签主机名(http://intranet/)只可能解析到内网
  if (!host.includes('.') && !host.includes(':')) return true
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (v4) {
    const a = Number(v4[1])
    const b = Number(v4[2])
    return (
      a === 0 ||
      a === 127 ||
      a === 10 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    )
  }
  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true
    // IPv4 映射地址。WHATWG URL 会把 [::ffff:127.0.0.1] 归一成十六进制 [::ffff:7f00:1],
    // 两种写法都要还原成 IPv4 再判。
    const mappedDotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host)
    if (mappedDotted?.[1]) return isPrivateOrLocalHost(mappedDotted[1])
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
    if (mappedHex?.[1] && mappedHex[2]) {
      const hi = Number.parseInt(mappedHex[1], 16)
      const lo = Number.parseInt(mappedHex[2], 16)
      return isPrivateOrLocalHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
    }
    const first = Number.parseInt(host.split(':')[0] || '0', 16)
    // fc00::/7(唯一本地)与 fe80::/10(链路本地)
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80
  }
  return false
}

/** 校验「由本机抓取」的出站 URL;通过则返回归一化后的 URL 字符串。 */
export function assertFetchableOutboundUrl(source: string): string {
  const raw = String(source ?? '').trim()
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`出站媒体 URL 不合法: ${raw.slice(0, 120)}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`出站媒体 URL 只支持 http(s): ${url.protocol}`)
  }
  if (url.username || url.password) {
    throw new Error('出站媒体 URL 不允许携带账号密码')
  }
  if (isPrivateOrLocalHost(url.hostname)) {
    throw new Error(
      `出站媒体 URL 指向本机/内网地址,已拒绝(防止把内网内容发到会话): ${url.hostname}`,
    )
  }
  return url.toString()
}

/** 可注入的抓取函数(各适配器自带的 FetchLike 与全局 fetch 都满足) */
export type OutboundFetch = (url: string, init?: RequestInit) => Promise<Response>

/**
 * 读取出站媒体字节。
 * - 本地:先校验来源(resolveOutboundLocalPath),再 stat 判上限,最后才读;
 * - URL:先校验来源(assertFetchableOutboundUrl),先看声明长度再读正文。
 * 两处来源都按 maxBytes 双检;失败一律抛可读错误,文案不含受保护文件的路径。
 */
export async function loadOutboundBytes(opts: {
  source: string
  maxBytes: number
  fetchImpl?: OutboundFetch
  timeoutMs?: number
}): Promise<{ bytes: Buffer; fileName: string }> {
  const source = String(opts.source ?? '').trim()
  const maxBytes = Math.max(0, Number(opts.maxBytes) || 0)
  if (isHttpUrl(source)) {
    const url = assertFetchableOutboundUrl(source)
    const fetchImpl = opts.fetchImpl ?? fetch
    let res: Response
    try {
      res = await fetchImpl(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000) })
    } catch (err) {
      throw new Error(`出站媒体下载失败: ${errText(err)}`)
    }
    if (!res.ok) throw new Error(`出站媒体下载失败 HTTP ${res.status}`)
    const declared = Number(res.headers?.get?.('content-length') ?? 0)
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`出站媒体过大: 声明长度 ${declared} 字节 > 上限 ${maxBytes} 字节`)
    }
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.byteLength > maxBytes) {
      throw new Error(`出站媒体过大: ${bytes.byteLength} 字节 > 上限 ${maxBytes} 字节`)
    }
    let fileName = ''
    try {
      fileName = path.basename(new URL(url).pathname)
    } catch {
      fileName = ''
    }
    if (!fileName) {
      const disposition = res.headers?.get?.('content-disposition') ?? ''
      fileName = /filename="?([^";]+)"?/i.exec(disposition)?.[1] || 'download.bin'
    }
    return { bytes, fileName }
  }

  const resolved = resolveOutboundLocalPath(source)
  const stat = await fsp.stat(resolved).catch(() => null)
  if (!stat) throw new Error(`出站媒体文件不存在: ${source}`)
  if (!stat.isFile()) throw new Error(`出站媒体不是普通文件: ${source}`)
  if (stat.size > maxBytes) {
    throw new Error(`出站媒体文件过大: ${stat.size} 字节 > 上限 ${maxBytes} 字节`)
  }
  return { bytes: await fsp.readFile(resolved), fileName: path.basename(resolved) }
}

/**
 * 把一次附件失败归纳成一句**不含路径**的短原因(不把受保护文件名回显到会话)。
 */
export function describeMediaFailure(err: unknown): string {
  const msg = errText(err)
  if (/受保护/.test(msg)) return '文件受保护,不能发送到会话'
  if (/本机\/内网|账号密码|http\(s\)|不合法/.test(msg)) return '链接地址不允许发送'
  if (/过大/.test(msg)) return '超过大小上限'
  if (/不存在|不是普通文件/.test(msg)) return '文件不存在'
  return msg.slice(0, 80) || '发送失败'
}

/**
 * 把失败附件汇总成一句说明附在正文后 —— 教师看得到「有东西没发出去」,
 * 而不是附件被静默丢掉(与 batch156「不得静默成功」同口径)。
 */
export function appendMediaFailureNote(text: string, failures: readonly string[]): string {
  if (failures.length === 0) return text
  const shown = [...new Set(failures)].slice(0, 3).join('、')
  const note = `（${failures.length} 个附件发送失败:${shown}${new Set(failures).size > 3 ? '…' : ''}）`
  return text ? `${text}\n${note}` : note
}
