// =============================================================
// dsh-im 固定同源代理
//
// 唯一上游是主进程持有的内部 DshImWebHost。调用方不能提交 URL；
// /im 之外的路径、非 loopback 上游和跨源重定向一律拒绝。
// token 只在主进程追加到首次宿主请求，绝不返回给 React。
// =============================================================

import http from 'node:http'
import type { Duplex } from 'node:stream'
import type { DshImWebHost } from '../dsh/im-host'

export interface DshImProxyOptions {
  /** 由宿主生命周期管理器提供；不接收 Renderer 或 HTTP 请求中的地址。 */
  getHost: () => Promise<DshImWebHost> | DshImWebHost
  /** 外链只交给桌面 Shell；远程浏览器由 target=_blank 自行打开。 */
  openExternal?: (url: string) => void
  /** 受信任的桌面载体 Origin；仍拒绝其他跨源请求。 */
  allowedOrigins?: readonly string[]
  /** 装配层注入的远程面安全头；内部 Host 不设置。 */
  extraSecurityHeaders?: Record<string, string>
  basePath?: '/im'
}

export interface DshImProxy {
  /** 返回 false 表示该请求不属于固定 /im 命名空间。 */
  handleRequest: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>
  handleUpgrade: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => Promise<boolean>
  close: () => void
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])
const REDIRECTS = new Set([301, 302, 303, 307, 308])

function isLoopback(hostname: string): boolean {
  const value = hostname.toLowerCase()
  return value === 'localhost' || value === '127.0.0.1' || value === '[::1]' || value === '::1'
}

function parseInternalUpstream(raw: string): URL | null {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' || !isLoopback(url.hostname)) return null
    if (url.username || url.password) return null
    return url
  } catch {
    return null
  }
}

function matchesPrefix(pathname: string, basePath: string): boolean {
  return pathname === basePath || pathname.startsWith(`${basePath}/`)
}

function upstreamPath(pathname: string, basePath: string): string {
  if (pathname === basePath || pathname === `${basePath}/`) return '/'
  return pathname.slice(basePath.length) || '/'
}

function appendLaunchToken(target: URL, upstream: URL, pathname: string, cookie?: string): void {
  if (pathname !== '/') return
  const authenticated = Boolean(
    cookie?.split(/;\s*/).some((part) => /^dsh-auth-[^=]+=/i.test(part)),
  )
  if (authenticated) {
    target.searchParams.delete('token')
    return
  }
  if (target.searchParams.has('token')) return
  const token = upstream.searchParams.get('token')
  if (token) target.searchParams.set('token', token)
}

function rewriteRequestHeaders(
  headers: http.IncomingHttpHeaders,
  target: URL,
  requestUrl: URL,
  basePath: string,
): http.OutgoingHttpHeaders {
  const result: http.OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase()
    if (HOP_BY_HOP.has(lower) || lower === 'host' || lower === 'content-length') continue
    if (lower === 'cookie') {
      result[name] = String(value)
        .split(/;\s*/)
        .filter((part) => !/^(ea_k|ea_cid|ea_internal_k|ea_internal_cid)=/i.test(part))
        .join('; ')
    } else if (lower === 'origin') {
      result[name] = target.origin
    } else if (lower === 'referer') {
      try {
        const referer = new URL(String(value))
        result[name] =
          referer.origin === requestUrl.origin
            ? new URL(`${upstreamPath(referer.pathname, basePath)}${referer.search}`, target).href
            : referer.href
      } catch {
        result[name] = value
      }
    } else {
      result[name] = value
    }
  }
  result.host = target.host
  return result
}

function rewriteSetCookie(raw: string, basePath: string, plaintext: boolean): string {
  return raw
    .split(/;\s*/)
    .filter((part) => !/^domain=/i.test(part) && !(plaintext && /^secure$/i.test(part)))
    .map((part) => {
      const match = /^path=(.*)$/i.exec(part)
      if (!match) return part
      const path = match[1].replace(/^"|"$/g, '')
      if (!path.startsWith('/') || path.startsWith(basePath)) return part
      return `Path=${basePath}${path === '/' ? '/' : path}`
    })
    .join('; ')
}

function responseHeaders(
  headers: http.IncomingHttpHeaders,
  basePath: string,
  plaintext: boolean,
): http.OutgoingHttpHeaders {
  const result: http.OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers)) {
    if (HOP_BY_HOP.has(name.toLowerCase())) continue
    if (name.toLowerCase() === 'set-cookie' && Array.isArray(value)) {
      result[name] = value.map((cookie) => rewriteSetCookie(cookie, basePath, plaintext))
    } else {
      result[name] = value
    }
  }
  return result
}

function trustedOrigin(raw: string, requestUrl: URL, allowed?: readonly string[]): boolean {
  if (allowed?.includes(raw)) return true
  try {
    return new URL(raw).origin === requestUrl.origin
  } catch {
    return false
  }
}

function parseRequestUrl(req: http.IncomingMessage): URL | null {
  try {
    const encrypted = Boolean((req.socket as { encrypted?: boolean }).encrypted)
    const authority = req.headers.host ?? 'proxy.invalid'
    return new URL(req.url ?? '/', `${encrypted ? 'https' : 'http'}://${authority}`)
  } catch {
    return null
  }
}

function mappedRedirect(raw: string, target: URL, basePath: string): string | null {
  let next: URL
  try {
    next = new URL(raw, target)
  } catch {
    return null
  }
  if (next.origin !== target.origin) return null
  const path =
    next.pathname.startsWith(`${basePath}/`) || next.pathname === basePath
      ? next.pathname
      : `${basePath}${next.pathname === '/' ? '/' : next.pathname}`
  return `${path}${next.search}${next.hash}`
}

function sendError(
  res: http.ServerResponse,
  status: number,
  message: string,
  extraSecurityHeaders?: Record<string, string>,
): void {
  if (res.headersSent || res.destroyed) return
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...extraSecurityHeaders,
  })
  res.end(message)
}

function requestOnce(
  method: string,
  target: URL,
  headers: http.OutgoingHttpHeaders,
  req: http.IncomingMessage,
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const transport = http
    const outgoing = transport.request(target, { method, headers, timeout: 30_000 }, (incoming) =>
      resolve(incoming),
    )
    outgoing.on('timeout', () => outgoing.destroy(new Error('dsh-im upstream timed out')))
    outgoing.on('error', reject)
    req.on('aborted', () => outgoing.destroy(new Error('dsh-im request aborted')))
    req.pipe(outgoing)
  })
}

export function createDshImProxy(options: DshImProxyOptions): DshImProxy {
  const basePath = options.basePath ?? '/im'

  const resolveTarget = async (): Promise<{ host: DshImWebHost; upstream: URL } | null> => {
    const host = await options.getHost()
    if (host.status().phase !== 'ready') return null
    const raw = host.getUpstreamUrl()
    if (!raw) return null
    const upstream = parseInternalUpstream(raw)
    if (!upstream) throw new Error('dsh-im host returned a non-internal upstream')
    return { host, upstream }
  }

  const handleRequest: DshImProxy['handleRequest'] = async (req, res) => {
    const requestUrl = parseRequestUrl(req)
    if (!requestUrl) {
      sendError(res, 400, 'bad request target')
      return true
    }
    if (!matchesPrefix(requestUrl.pathname, basePath)) return false
    if (req.headers.origin) {
      if (!trustedOrigin(req.headers.origin, requestUrl, options.allowedOrigins)) {
        sendError(res, 403, 'dsh-im cross-origin request blocked')
        return true
      }
    }

    try {
      const resolved = await resolveTarget()
      if (!resolved) {
        sendError(res, 503, 'dsh-im host is not ready')
        return true
      }
      const method = req.method ?? 'GET'
      const target = new URL(resolved.upstream)
      target.pathname = upstreamPath(requestUrl.pathname, basePath)
      target.search = requestUrl.search
      target.hash = ''
      appendLaunchToken(target, resolved.upstream, target.pathname, req.headers.cookie)
      const headers = rewriteRequestHeaders(req.headers, target, requestUrl, basePath)
      const incoming = await requestOnce(method, target, headers, req)
      if (!REDIRECTS.has(incoming.statusCode ?? 0)) {
        const encrypted = Boolean((req.socket as { encrypted?: boolean }).encrypted)
        res.writeHead(incoming.statusCode ?? 502, {
          ...responseHeaders(incoming.headers, basePath, !encrypted),
          ...options.extraSecurityHeaders,
        })
        incoming.on('error', () => res.destroy())
        incoming.pipe(res)
        return true
      }
      const location = incoming.headers.location
      incoming.resume()
      if (!location) {
        sendError(res, 502, 'dsh-im redirect has no location')
        return true
      }
      const mapped = mappedRedirect(location, target, basePath)
      if (!mapped) {
        let external: URL | null = null
        try {
          external = new URL(location, target)
        } catch {
          external = null
        }
        if (external && ['http:', 'https:'].includes(external.protocol)) {
          options.openExternal?.(external.href)
        }
        sendError(res, 403, 'dsh-im cross-origin redirect blocked')
        return true
      }
      // 把重定向与 Set-Cookie 返回浏览器，由浏览器维护上游会话；代理不内部跟随，
      // 否则每次都会丢掉中间响应里的登录 Cookie，形成 302 循环。
      const encrypted = Boolean((req.socket as { encrypted?: boolean }).encrypted)
      const responseHeadersOut = {
        ...responseHeaders(incoming.headers, basePath, !encrypted),
        ...options.extraSecurityHeaders,
      }
      delete responseHeadersOut.location
      res.writeHead(incoming.statusCode || 302, {
        ...responseHeadersOut,
        Location: mapped,
      })
      res.end()
      return true
    } catch (err) {
      sendError(res, 502, err instanceof Error ? err.message : 'dsh-im proxy failed')
    }
    return true
  }

  const handleUpgrade: DshImProxy['handleUpgrade'] = async (req, socket, head) => {
    const requestUrl = parseRequestUrl(req)
    if (!requestUrl) {
      socket.destroy()
      return true
    }
    if (!matchesPrefix(requestUrl.pathname, basePath)) return false
    if (req.headers.origin) {
      if (!trustedOrigin(req.headers.origin, requestUrl, options.allowedOrigins)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return true
      }
    }
    try {
      const resolved = await resolveTarget()
      if (!resolved) {
        socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
        return true
      }
      const target = new URL(resolved.upstream)
      target.pathname = upstreamPath(requestUrl.pathname, basePath)
      target.search = requestUrl.search
      target.hash = ''
      appendLaunchToken(target, resolved.upstream, target.pathname, req.headers.cookie)
      const headers = rewriteRequestHeaders(req.headers, target, requestUrl, basePath)
      headers.upgrade = req.headers.upgrade ?? 'websocket'
      headers.connection = 'Upgrade'
      const outgoing = http.request({
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers,
      })
      outgoing.on('upgrade', (incoming, upstreamSocket, upstreamHead) => {
        const responseHead = Buffer.concat([
          Buffer.from(
            `HTTP/1.1 ${incoming.statusCode ?? 101} ${incoming.statusMessage ?? 'Switching Protocols'}\r\n`,
          ),
          ...Object.entries(incoming.headers).flatMap(([name, value]) =>
            Array.isArray(value)
              ? value.map((item) => Buffer.from(`${name}: ${item}\r\n`))
              : [Buffer.from(`${name}: ${value}\r\n`)],
          ),
          Buffer.from('\r\n'),
        ])
        socket.write(responseHead)
        if (upstreamHead.length) socket.write(upstreamHead)
        if (head.length) upstreamSocket.write(head)
        socket.pipe(upstreamSocket).pipe(socket)
        socket.on('error', () => upstreamSocket.destroy())
        upstreamSocket.on('error', () => socket.destroy())
        socket.on('close', () => upstreamSocket.destroy())
        upstreamSocket.on('close', () => socket.destroy())
      })
      outgoing.on('response', (incoming) => {
        incoming.resume()
        socket.end(
          `HTTP/1.1 ${incoming.statusCode ?? 502} ${incoming.statusMessage ?? 'Bad Gateway'}\r\nConnection: close\r\n\r\n`,
        )
      })
      outgoing.on('error', () => socket.destroy())
      if (head.length) outgoing.write(head)
      outgoing.end()
    } catch {
      socket.destroy()
    }
    return true
  }

  return {
    handleRequest,
    handleUpgrade,
    close: () => {},
  }
}
