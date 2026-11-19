// =============================================================
// adapters/email/mime-text — 入站邮件正文提取(纯函数,可独立测试)
// batch52: 原 extractPlainBody 不解析 MIME/编码,中文邮件(base64/QP)
// 全是乱码。本模块: 拆 headers/body → multipart 按边界取 text/plain
// (回落 text/html 去标签) → base64/quoted-printable 解码 → charset 转码。
// 深度上限防畸形嵌套;解码失败回落原文,绝不抛错打断入站链路。
// =============================================================

import { truncateUtf16Safe } from '@shared/text-truncate'

const MAX_DEPTH = 5
const MAX_BODY_CHARS = 8000

interface MimePart {
  headers: Record<string, string>
  body: string
}

/** 拆头部与正文: 首个空行分隔;头部按小写键归一(含折行展开) */
function splitHeadersBody(raw: string): MimePart {
  const normalized = raw.replace(/\r\n/g, '\n')
  const idx = normalized.indexOf('\n\n')
  if (idx === -1) return { headers: {}, body: normalized }
  const headerText = normalized.slice(0, idx)
  const body = normalized.slice(idx + 2)
  const headers: Record<string, string> = {}
  // 折行: 以空白续行并入上一头部值
  const unfolded = headerText.replace(/\n[ \t]+/g, ' ')
  for (const line of unfolded.split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim().toLowerCase()
    headers[key] = line.slice(colon + 1).trim()
  }
  return { headers, body }
}

/** base64 解码(去空白);失败返回 null */
function decodeBase64(text: string): Buffer | null {
  const clean = text.replace(/\s+/g, '')
  if (!clean || !/^[A-Za-z0-9+/=]+$/.test(clean)) return null
  try {
    return Buffer.from(clean, 'base64')
  } catch {
    return null
  }
}

/** quoted-printable 解码(软换行 =\n 合并,=XX 十六进制);失败返回 null */
function decodeQuotedPrintable(text: string): Buffer | null {
  try {
    const joined = text.replace(/=\r?\n/g, '')
    const bytes: number[] = []
    for (let i = 0; i < joined.length; i++) {
      const ch = joined[i]
      if (ch === '=' && i + 3 <= joined.length) {
        const hex = joined.slice(i + 1, i + 3)
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
          bytes.push(Number.parseInt(hex, 16))
          i += 2
          continue
        }
      }
      bytes.push(ch.charCodeAt(0) & 0xff)
    }
    return Buffer.from(bytes)
  } catch {
    return null
  }
}

/** 按 charset 转码为字符串;未知字符集回落 utf8 */
function decodeCharset(buf: Buffer, charset: string | undefined): string {
  const cs = (charset || 'utf-8').toLowerCase().replace(/^"|"$/g, '')
  try {
    return new TextDecoder(cs).decode(buf)
  } catch {
    return buf.toString('utf8')
  }
}

/** 从 Content-Type 头取参数(boundary/charset) */
function contentTypeParam(header: string | undefined, param: string): string | undefined {
  if (!header) return undefined
  const re = new RegExp(`${param}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i')
  const m = re.exec(header)
  return m ? (m[1] ?? m[2]) : undefined
}

/** HTML 粗略降级为纯文本 */
function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
}

/** 按边界拆 multipart 段(不含 preamble/epilogue) */
function splitMultipart(body: string, boundary: string): string[] {
  const delim = `--${boundary}`
  const parts: string[] = []
  let current: string | null = null
  for (const line of body.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === delim || trimmed === `${delim}--`) {
      if (current !== null) parts.push(current)
      current = trimmed === `${delim}--` ? null : ''
      continue
    }
    if (current !== null) current += `${line}\n`
  }
  if (current !== null) parts.push(current)
  return parts
}

/** 递归提取可读正文: multipart 优先 text/plain,单段按编码解码 */
function extractFromPart(part: MimePart, depth: number): string {
  const ct = part.headers['content-type'] || 'text/plain'
  if (/^multipart\//i.test(ct) && depth < MAX_DEPTH) {
    const boundary = contentTypeParam(ct, 'boundary')
    if (boundary) {
      const segments = splitMultipart(part.body, boundary).map(splitHeadersBody)
      const plain = segments.find((s) => /^text\/plain/i.test(s.headers['content-type'] || ''))
      const html = segments.find((s) => /^text\/html/i.test(s.headers['content-type'] || ''))
      const nested = segments.find((s) => /^multipart\//i.test(s.headers['content-type'] || ''))
      const picked = plain ?? nested ?? html
      if (picked) {
        const text = extractFromPart(picked, depth + 1)
        if (text) return text
      }
      // 无类型标注的段: 逐个尝试,取首个非空
      for (const seg of segments) {
        const text = extractFromPart(seg, depth + 1)
        if (text.trim()) return text
      }
      return ''
    }
  }
  const encoding = (part.headers['content-transfer-encoding'] || '').toLowerCase().trim()
  let buf: Buffer | null = null
  if (encoding === 'base64') buf = decodeBase64(part.body)
  else if (encoding === 'quoted-printable') buf = decodeQuotedPrintable(part.body)
  const charset = contentTypeParam(ct, 'charset')
  // batch76: 无 CTE 的 8-bit 正文 — 入站按 latin1 保字节,此处还原原始字节
  // 再按 charset 转码(GBK 等);原直接用 part.body 字符串,latin1 高位字节
  // 会被当 Unicode 码点而非原字节,中文乱码。
  if (!buf) buf = Buffer.from(part.body, 'latin1')
  let text = decodeCharset(buf, charset)
  if (/^text\/html/i.test(ct) || /<html|<body|<div/i.test(text)) {
    text = stripHtml(text)
  }
  return text.replace(/\s+/g, ' ').trim()
}

/** 入站邮件原文 → 可读正文(长度上限 8000;任何异常回落原文截断) */
export function extractMimeText(raw: string): string {
  if (!raw) return ''
  try {
    const part = splitHeadersBody(raw)
    const text = extractFromPart(part, 0)
    // batch137: 码点边界回退 — 原裸 slice(0,8000) 截断点恰为高代理时
    // 产出孤立代理项进入 Agent prompt/JSON 乱码(text-truncate 契约)。
    return truncateUtf16Safe(text, MAX_BODY_CHARS)
  } catch {
    return truncateUtf16Safe(raw, MAX_BODY_CHARS)
  }
}
