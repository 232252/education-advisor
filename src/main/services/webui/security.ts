// =============================================================
// WebUI 局域网安全 — 256-bit 持久令牌 / 绑定范围 / Origin / 限流
// 默认：局域网可达，但公网来源丢弃；令牌不轮换，长度固定。
// =============================================================

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import net from 'node:net'
import os from 'node:os'

export const WEBUI_ACCESS_TOKEN_KEY = 'webui-access-token'
/** 本地 Web 管理端凭据；不能由普通 teacher 链接自选。 */
export const WEBUI_OWNER_TOKEN_KEY = 'webui-owner-token'
export const WEBUI_CLIENT_COOKIE = 'ea_cid'
/** 旧 Cloudflare 隧道密钥，启动时清掉 */
export const LEGACY_CF_TUNNEL_SECRET_KEY = 'webui-cf-tunnel-token'
export const ACCESS_TOKEN_BYTES = 32
const MIN_TOKEN_CHARS = 32

export type WebUiProtocol = 'http' | 'https'
export type WebUiBind = 'loopback' | 'lan' | 'all'

export function generateAccessToken(): string {
  return randomBytes(ACCESS_TOKEN_BYTES).toString('base64url')
}

export function isUsableAccessToken(token: string): boolean {
  return (
    typeof token === 'string' && token.length >= MIN_TOKEN_CHARS && /^[A-Za-z0-9_-]+$/.test(token)
  )
}

export function tokenBits(token: string): number {
  if (!isUsableAccessToken(token)) return 0
  return Math.floor((token.length * 6) / 8) * 8
}

/** SHA-256 后再定长比较，避免长度/短路计时泄漏 */
export function tokensMatch(got: string, expected: string): boolean {
  if (!got || !expected) return false
  const a = createHash('sha256').update(got).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

export function normalizeRemoteAddress(addr?: string | null): string {
  if (!addr) return ''
  let a = addr.trim().toLowerCase()
  if (a.startsWith('::ffff:')) a = a.slice(7)
  const zone = a.indexOf('%')
  if (zone >= 0) a = a.slice(0, zone)
  if (a.startsWith('[') && a.endsWith(']')) a = a.slice(1, -1)
  return a
}

export function isLoopbackAddress(addr?: string | null): boolean {
  const a = normalizeRemoteAddress(addr)
  if (!a) return false
  if (a === '::1' || a === 'localhost') return true
  if (net.isIP(a) === 4) {
    const n = a.split('.').map(Number)
    return n[0] === 127
  }
  return false
}

export function expandIpv6(ip: string): string | null {
  const a = normalizeRemoteAddress(ip)
  if (!a || net.isIP(a) !== 6) return null
  if (a.includes('.')) return null
  const [leftRaw, rightRaw] = a.split('::')
  const left = leftRaw ? leftRaw.split(':').filter(Boolean) : []
  const right = a.includes('::') ? (rightRaw ? rightRaw.split(':').filter(Boolean) : []) : []
  if (!a.includes('::')) {
    if (left.length !== 8) return null
    return left.map((p) => p.padStart(4, '0')).join(':')
  }
  const missing = 8 - left.length - right.length
  if (missing < 0) return null
  return [...left, ...Array(missing).fill('0'), ...right].map((p) => p.padStart(4, '0')).join(':')
}

export function ipv6Prefix64(ip: string): string | null {
  const full = expandIpv6(ip)
  if (!full) return null
  return full.split(':').slice(0, 4).join(':')
}

function isRfc1918OrLinkLocalV4(ip: string): boolean {
  const n = ip.split('.').map(Number)
  if (n.length !== 4 || n.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return false
  const [a, b] = n
  if (a === 10) return true
  if (a === 192 && b === 168) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 169 && b === 254) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

export function isPrivateOrLoopbackAddress(addr?: string | null): boolean {
  const a = normalizeRemoteAddress(addr)
  if (!a) return false
  if (isLoopbackAddress(a)) return true
  if (net.isIP(a) === 4) return isRfc1918OrLinkLocalV4(a)
  if (net.isIP(a) === 6) {
    const full = expandIpv6(a)
    if (!full) return false
    const head = parseInt(full.slice(0, 4), 16)
    if ((head & 0xfe00) === 0xfc00) return true
    if ((head & 0xffc0) === 0xfe80) return true
    return false
  }
  return false
}

export function localIpv6Prefix64s(): string[] {
  const out = new Set<string>()
  for (const addrs of Object.values(os.networkInterfaces())) {
    if (!addrs) continue
    for (const addr of addrs) {
      if (addr.internal) continue
      const ip = addr.address
      if (!ip || net.isIP(ip) !== 6) continue
      const prefix = ipv6Prefix64(ip)
      if (prefix && !prefix.startsWith('fe80:')) out.add(prefix)
    }
  }
  return [...out]
}

/**
 * batch252:IPv6 允许段按时间窗重算。教师带着笔记本换教室 / 换 Wi-Fi 之后,网卡上的前缀变了,
 * 而网关启动时算好的那份不认新地址(界面列出新地址、网关却 source denied,要等网关重启)。
 * 每条请求都重算太浪费(os.networkInterfaces 是系统调用),窗口内用上一次的结果。
 */
export function createPrefixCache(
  ttlMs: number,
  compute: () => string[] = localIpv6Prefix64s,
): () => string[] {
  let cached: string[] = []
  let computedAt = Number.NEGATIVE_INFINITY
  return () => {
    const now = Date.now()
    if (now - computedAt > ttlMs) {
      cached = compute()
      computedAt = now
    }
    return cached
  }
}

export function remoteAllowed(
  addr: string | null | undefined,
  bind: WebUiBind,
  localPrefixes: string[] = localIpv6Prefix64s(),
): boolean {
  const a = normalizeRemoteAddress(addr)
  if (!a) return false
  if (bind === 'all') return true
  if (bind === 'loopback') return isLoopbackAddress(a)
  if (isPrivateOrLoopbackAddress(a)) return true
  if (net.isIP(a) === 6) {
    const prefix = ipv6Prefix64(a)
    return Boolean(prefix && localPrefixes.includes(prefix))
  }
  return false
}

export function originAllowed(
  req: Pick<IncomingMessage, 'headers'>,
  protocol: WebUiProtocol,
  allowedOrigins: readonly string[] = [],
): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  if (allowedOrigins.includes(origin)) return true
  try {
    const o = new URL(origin)
    if (o.protocol !== `${protocol}:`) return false
    const host = req.headers.host
    return Boolean(host && o.host === host)
  } catch {
    return false
  }
}

/**
 * batch97: 请求目标安全解析(网关所有 new URL 的单一入口)。
 * 畸形绝对形式请求行(如 `GET http://[ HTTP/1.1`)使 new URL 抛
 * Invalid URL — admit/onRequest/onUpgrade 无守卫时未鉴权请求即可
 * uncaughtException 且响应永挂。解析失败返回 null,调用方回 400/断连。
 */
export function parseRequestUrl(req: IncomingMessage): URL | null {
  try {
    return new URL(req.url || '/', 'https://webui.local')
  } catch {
    return null
  }
}

/**
 * batch251:请求带来的全部凭据,按「查询串 k → Bearer → X-EA-Token → Cookie ea_k」的顺序。
 * 网关拿它们逐个比对、有一份对就放行——以前只比第一份:教师刷新令牌后,手机书签里的旧 ?k=
 * 会盖过浏览器记住的新 Cookie(401,还计一次失败)。
 * 畸形百分号编码的那一条跳过,不影响其余凭据(防呆见下)。
 */
export function tokensFromRequest(req: IncomingMessage, cookieName = 'ea_k'): string[] {
  const out: string[] = []
  const url = parseRequestUrl(req)
  const q = url?.searchParams.get('k')
  if (q) out.push(q)
  const auth = req.headers.authorization
  if (typeof auth === 'string') {
    const m = /^Bearer\s+(\S+)/i.exec(auth.trim())
    if (m?.[1]) out.push(m[1])
  }
  const header = req.headers['x-ea-token']
  if (typeof header === 'string' && header) out.push(header)
  const cookie = req.headers.cookie || ''
  const m = new RegExp(`(?:^|;\\s*)${cookieName}=([^;]+)`).exec(cookie)
  if (m) {
    // 防呆: 畸形百分号编码(如 ea_k=%)使 decodeURIComponent 抛 URIError,
    // 网关 admit 无 try-catch → 未鉴权请求即可崩溃主进程。这一条丢弃,走正常鉴权失败。
    try {
      out.push(decodeURIComponent(m[1]))
    } catch {
      /* 丢弃这一条 */
    }
  }
  return out
}

export function clientIdFromRequest(
  req: Pick<IncomingMessage, 'headers'>,
  secret?: string,
  cookieName = WEBUI_CLIENT_COOKIE,
): string {
  const cookie = req.headers.cookie || ''
  const match = new RegExp(`(?:^|;\\s*)${cookieName}=([^;]+)`).exec(cookie)
  if (!match?.[1]) return ''
  try {
    const raw = decodeURIComponent(match[1])
    const [value, signature] = raw.split('.')
    if (!value || !/^[A-Za-z0-9_-]{8,128}$/.test(value)) return ''
    if (secret) {
      if (!signature) return ''
      const expected = createHmac('sha256', secret).update(value).digest('base64url')
      const a = Buffer.from(signature)
      const b = Buffer.from(expected)
      if (a.length !== b.length || !timingSafeEqual(a, b)) return ''
    }
    return value
  } catch {
    return ''
  }
}

export function clientIdCookie(
  clientId: string,
  secret?: string,
  cookieName = WEBUI_CLIENT_COOKIE,
): string {
  const value = secret
    ? `${clientId}.${createHmac('sha256', secret).update(clientId).digest('base64url')}`
    : clientId
  return `${cookieName}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict`
}

/** 请求带来的第一份凭据(顺序见 tokensFromRequest);没有给空串 */
export function tokenFromRequest(req: IncomingMessage, cookieName = 'ea_k'): string {
  return tokensFromRequest(req, cookieName)[0] ?? ''
}

export function sessionCookie(token: string, secure: boolean, cookieName = 'ea_k'): string {
  const parts = [
    `${cookieName}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=31536000',
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function securityHeaders(): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  }
}

/** Remote-only CSP. Inline theme bootstrap scripts are allowlisted by SHA-256. */
export function remoteWebSecurityHeaders(
  inlineScriptHashes: readonly string[] = [],
): Record<string, string> {
  const scriptSources = ["'self'", ...inlineScriptHashes.map((hash) => `'sha256-${hash}'`)].join(
    ' ',
  )
  return {
    ...securityHeaders(),
    'Content-Security-Policy': [
      "default-src 'self'",
      `script-src ${scriptSources}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "media-src 'self' blob: https:",
      "frame-src 'self' blob:",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
  }
}

const FAIL_LIMIT = 12
const LOCK_MS = 30_000
/**
 * batch251:失败计数的时间窗(滑动)。以前计数只增不减,只有同来源认证成功、或锁过期才清:
 * 教师手机书签里存着旧令牌时,每次从书签打开算一次失败,隔几天攒满 12 次就被锁 30 秒——
 * 这期间连对的链接也 429。隔了超过这个窗再错,从头数起。
 */
const FAIL_WINDOW_MS = 5 * 60 * 1000

interface AuthFailRow {
  n: number
  lockUntil: number
  /** 最近一次失败的时刻 */
  lastAt: number
}

/**
 * batch89: 限流键 — IPv6 按 /64 前缀计数(常规分配单位),
 * 原按完整地址计数,同一 /64 内换地址即重置 12 次额度,可无限爆破令牌。
 * IPv4/回环仍逐地址(::1 的 /64 是 0:0:0:0,为避免把无关地址误并,
 * 回环与 IPv4 保持原口径)。
 */
function authFailKey(ip: string): string {
  const a = normalizeRemoteAddress(ip) || ip
  if (a === '::1' || a === 'localhost') return a
  const prefix = ipv6Prefix64(a)
  return prefix ? `v6/${prefix}` : a
}

export function createAuthGuard() {
  const fails = new Map<string, AuthFailRow>()
  return {
    blocked(ip: string): boolean {
      const key = authFailKey(ip)
      const row = fails.get(key)
      if (!row) return false
      if (row.lockUntil && Date.now() < row.lockUntil) return true
      if (row.lockUntil && Date.now() >= row.lockUntil) {
        fails.delete(key)
        return false
      }
      return false
    },
    fail(ip: string): void {
      const key = authFailKey(ip)
      const at = Date.now()
      const row = fails.get(key)
      if (!row || at - row.lastAt > FAIL_WINDOW_MS) {
        fails.set(key, { n: 1, lockUntil: 0, lastAt: at })
        return
      }
      row.n += 1
      row.lastAt = at
      if (row.n >= FAIL_LIMIT) row.lockUntil = at + LOCK_MS
    },
    ok(ip: string): void {
      fails.delete(authFailKey(ip))
    },
  }
}

export function listenHost(bind: WebUiBind, ipv6: boolean): string {
  if (bind === 'loopback') return ipv6 ? '127.0.0.1 / ::1' : '127.0.0.1'
  return ipv6 ? '::' : '0.0.0.0'
}
