// =============================================================
// dsh-im 固定同源代理
//
// 唯一上游是主进程持有的内部 DshImWebHost。调用方不能提交 URL；
// /im 之外的路径、非 loopback 上游和跨源重定向一律拒绝。
//
// 上游会话由主进程托管：dsh web 的登录 Cookie（dsh-auth-*）换到之后只缓存在
// 这里，随每个上游请求注入，不再下发给浏览器。原因有两个：
//   1. dsh web 每次启动换端口，登录 Cookie 的名字按 host:port 绑定、30 天有效——
//      浏览器里残留的旧 Cookie 会让「浏览器有没有 Cookie」和「上游认不认」对不上（401）；
//   2. 经中继访问时中继会洗掉请求里的 Cookie 头，Cookie 根本回不到这里。
// 启动 token 只在主进程用于换会话，绝不返回给 React。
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
  /**
   * 远程面页面在中继上的挂载前缀（/app/<deviceId>）。中继按它路由、剥掉前缀后转发到这里，
   * 所以重定向和 Cookie Path 要把前缀加回去；内部 Host 与局域网 WebUI 不设。
   */
  externalBasePath?: string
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
/** 与远程受控页的路径形状一致（remote-transport.ts 的 getRemotePageContext）。 */
const EXTERNAL_BASE_PATH = /^\/app\/[A-Za-z0-9_-]+$/
/** dsh web 的登录 Cookie 前缀（dsh-client-connection browser-auth.ts 的 COOKIE_PREFIX）。 */
const DSH_AUTH_COOKIE = /^dsh-auth-[^=;]+=/
/** 本应用各网关自己的凭据 Cookie 与 dsh 的登录 Cookie 都不原样转给上游：前者与上游无关，后者由这里托管。 */
const MANAGED_COOKIE = /^(?:ea(?:_[a-z0-9]+)*|dsh-auth-[^=;]+)=/i
const EXCHANGE_TIMEOUT_MS = 30_000
const SESSION_ERROR = 'dsh-im session unavailable'

/** 上游会话换不到（启动 token 被拒、上游不可达）或换到后仍被拒。 */
class DshImSessionError extends Error {
  constructor() {
    super(SESSION_ERROR)
    this.name = 'DshImSessionError'
  }
}

interface UpstreamSession {
  /** 换会话用的启动 token；上游换了 token（新进程）就丢弃旧会话。 */
  token: string
  /** dsh web 种下的 dsh-auth-<hash>=<value>；null 表示还没换到。 */
  cookie: string | null
  /** 同一会话只允许一次并发的 token 交换。 */
  pending: Promise<boolean> | null
}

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

/**
 * 去掉原始查询串里的 token 参数，其余部分按字节原样保留。
 * 不能经 searchParams 重排：dsh 前端的批量加载地址形如 /plugins/??包a,包b&rev=…，
 * 重新序列化会把逗号、斜杠、@ 编成百分号编码，上游就认不出这批插件了（全部 404）。
 */
function stripTokenParam(search: string): string {
  if (!search) return ''
  const parts = search
    .slice(1)
    .split('&')
    .filter((part) => {
      const rawName = part.split('=', 1)[0] ?? ''
      let name = rawName
      try {
        name = decodeURIComponent(rawName.replace(/\+/g, ' '))
      } catch {
        // 解不开的名字不是 token，原样保留。
      }
      return name !== 'token'
    })
  return parts.length ? `?${parts.join('&')}` : ''
}

function cookiePair(raw: string): string {
  return raw.split(';')[0]?.trim() ?? ''
}

function isDshAuthSetCookie(raw: string): boolean {
  return DSH_AUTH_COOKIE.test(cookiePair(raw))
}

/** 上游让这枚 Cookie 过期（Max-Age=0 或过去的 Expires）。 */
function isCookieDeletion(raw: string): boolean {
  if (/;\s*max-age=0(?![\d.])/i.test(raw)) return true
  const expires = /;\s*expires=([^;]+)/i.exec(raw)?.[1]
  if (!expires) return false
  const at = Date.parse(expires.trim())
  return Number.isFinite(at) && at <= Date.now()
}

function setCookieList(headers: http.IncomingHttpHeaders): string[] {
  const raw = headers['set-cookie']
  if (raw === undefined) return []
  return Array.isArray(raw) ? raw : [String(raw)]
}

/** 浏览器带来的 Cookie 里，除本应用网关凭据与 dsh 登录 Cookie 之外的那些。 */
function browserCookies(value: string | undefined): string[] {
  return (value ?? '').split(/;\s*/).filter((part) => part !== '' && !MANAGED_COOKIE.test(part))
}

/** 浏览器里残留的 dsh 登录 Cookie（多半是上一个端口的）：顺手让它过期，免得越攒越多。 */
function staleDshAuthCookies(
  value: string | undefined,
  basePath: string,
  externalBasePath: string,
): string[] {
  const seen = new Set<string>()
  const expired: string[] = []
  for (const part of (value ?? '').split(/;\s*/)) {
    const pair = part.trim()
    if (!DSH_AUTH_COOKIE.test(pair)) continue
    const name = cookiePair(pair).split('=')[0] ?? ''
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    expired.push(
      `${name}=; Path=${externalBasePath}${basePath}/; Max-Age=0; HttpOnly; SameSite=Strict`,
    )
  }
  return expired
}

function rewriteRequestHeaders(
  headers: http.IncomingHttpHeaders,
  target: URL,
  requestUrl: URL,
  basePath: string,
  externalBasePath: string,
  sessionCookie: string | null,
): http.OutgoingHttpHeaders {
  const result: http.OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase()
    if (
      HOP_BY_HOP.has(lower) ||
      lower === 'host' ||
      lower === 'content-length' ||
      lower === 'cookie'
    )
      continue
    if (lower === 'origin') {
      result[name] = target.origin
    } else if (lower === 'referer') {
      result[name] = mappedReferer(String(value), target, requestUrl, basePath, externalBasePath)
    } else {
      result[name] = value
    }
  }
  // 浏览器可能根本不带 Cookie（中继会洗掉），所以托管的那枚必须在循环之外追加。
  const kept = browserCookies(headers.cookie)
  if (sessionCookie) kept.push(sessionCookie)
  if (kept.length) result.cookie = kept.join('; ')
  result.host = target.host
  return result
}

function mappedReferer(
  value: string,
  target: URL,
  requestUrl: URL,
  basePath: string,
  externalBasePath: string,
): string {
  try {
    const referer = new URL(value)
    // 远程面的页面 origin 是中继，与本网关不同源；只认落在 /app/<id>/ 之下的路径。
    const trusted =
      referer.origin === requestUrl.origin ||
      (externalBasePath !== '' && referer.pathname.startsWith(`${externalBasePath}/`))
    if (!trusted) return value
    let pathname = referer.pathname
    if (externalBasePath !== '' && pathname.startsWith(`${externalBasePath}/`)) {
      pathname = pathname.slice(externalBasePath.length) || '/'
    }
    return new URL(`${upstreamPath(pathname, basePath)}${referer.search}`, target).href
  } catch {
    return value
  }
}

function rewriteSetCookie(
  raw: string,
  basePath: string,
  plaintext: boolean,
  externalBasePath: string,
): string {
  return raw
    .split(/;\s*/)
    .filter((part) => !/^domain=/i.test(part) && !(plaintext && /^secure$/i.test(part)))
    .map((part) => {
      const match = /^path=(.*)$/i.exec(part)
      if (!match) return part
      const path = match[1].replace(/^"|"$/g, '')
      const mounted = `${externalBasePath}${basePath}`
      if (!path.startsWith('/') || path.startsWith(mounted)) return part
      return `Path=${mounted}${path === '/' ? '/' : path}`
    })
    .join('; ')
}

function responseHeaders(
  headers: http.IncomingHttpHeaders,
  cookies: string[],
  basePath: string,
  plaintext: boolean,
  externalBasePath: string,
): http.OutgoingHttpHeaders {
  const result: http.OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase()
    // dsh 的登录 Cookie 由这里托管，不下发；其余 Set-Cookie 改写后照常给浏览器。
    if (HOP_BY_HOP.has(lower) || lower === 'set-cookie') continue
    result[name] = value
  }
  if (cookies.length) {
    result['set-cookie'] = cookies.map((cookie) =>
      rewriteSetCookie(cookie, basePath, plaintext, externalBasePath),
    )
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

function mappedRedirect(
  raw: string,
  target: URL,
  basePath: string,
  externalBasePath: string,
): string | null {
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
  return `${externalBasePath}${path}${next.search}${next.hash}`
}

function sendError(
  res: http.ServerResponse,
  status: number,
  message: string,
  securityHeaders?: Record<string, string>,
): void {
  if (res.headersSent || res.destroyed) return
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...securityHeaders,
  })
  res.end(message)
}

/**
 * 远程面的安全头是给应用自己的页面定的，套到被代理的 /im/ 上要改三处——不改的话连接中心面板在
 * 手机上是空壳（真实浏览器里量出来的，见 verify:webui:boot 的 remote-face 一步）：
 *   - X-Frame-Options: DENY 与 frame-ancestors 'none' 是防点击劫持的，可面板恰恰是被应用页面嵌进
 *     iframe 的文档 → 去掉前者，后者放开到同源；
 *   - script-src 只放行应用自己的内联脚本哈希，而 dsh web 的页面带有十来段自己的内联脚本 → 补 'unsafe-inline'；
 *   - dsh 客户端启动时用到 eval → 补 'unsafe-eval'。
 * 这份内容在桌面与局域网 WebUI 里本来就不带 CSP 运行，这里等价；其余指令
 * （connect-src / img-src / object-src …）原样保留。内部 Host 与局域网 WebUI 不注入安全头，等于原样。
 */
function proxiedSecurityHeaders(extra?: Record<string, string>): Record<string, string> {
  if (!extra) return {}
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(extra)) {
    const lower = name.toLowerCase()
    if (lower === 'x-frame-options') continue
    result[name] =
      lower === 'content-security-policy'
        ? value
            .replace(/frame-ancestors[^;]*/i, "frame-ancestors 'self'")
            .replace(/script-src[^;]*/i, "script-src 'self' 'unsafe-inline' 'unsafe-eval'")
        : value
  }
  return result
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
    // 同一个请求可能转发两次（会话失效后重试）；请求体已经读完的那次不能再 pipe，否则永远不会 end。
    if (req.readableEnded) outgoing.end()
    else req.pipe(outgoing)
  })
}

export function createDshImProxy(options: DshImProxyOptions): DshImProxy {
  const basePath = options.basePath ?? '/im'
  const externalBasePath = options.externalBasePath ?? ''
  if (externalBasePath !== '' && !EXTERNAL_BASE_PATH.test(externalBasePath)) {
    throw new Error('dsh-im proxy externalBasePath must look like /app/<deviceId>')
  }
  // 错误响应也要能被嵌:面板靠读 iframe 文档里的报错文本换成中文提示。
  const securityHeaders = proxiedSecurityHeaders(options.extraSecurityHeaders)

  /** 按上游 origin（端口）记：dsh web 每次启动换端口，旧端口的会话自然作废。 */
  const sessions = new Map<string, UpstreamSession>()

  const resolveTarget = async (): Promise<{ host: DshImWebHost; upstream: URL } | null> => {
    const host = await options.getHost()
    if (host.status().phase !== 'ready') return null
    const raw = host.getUpstreamUrl()
    if (!raw) return null
    const upstream = parseInternalUpstream(raw)
    if (!upstream) throw new Error('dsh-im host returned a non-internal upstream')
    return { host, upstream }
  }

  const sessionFor = (target: URL, upstream: URL): UpstreamSession | null => {
    const token = upstream.searchParams.get('token')
    if (!token) return null
    let session = sessions.get(target.origin)
    if (!session || session.token !== token) {
      session = { token, cookie: null, pending: null }
      sessions.set(target.origin, session)
      // 上游每次启动换端口，旧端口的会话留着没用。
      while (sessions.size > 8) {
        const oldest = sessions.keys().next().value
        if (oldest === undefined) break
        sessions.delete(oldest)
      }
    }
    return session
  }

  /** 用启动 token 换上游会话：GET /?token=…，上游 303 并在响应里种下登录 Cookie。 */
  const exchangeToken = (target: URL, token: string): Promise<string | null> => {
    const exchange = new URL(target.origin)
    exchange.pathname = '/'
    exchange.searchParams.set('token', token)
    return new Promise((resolve, reject) => {
      const outgoing = http.get(
        exchange,
        { headers: { accept: 'text/html' }, timeout: EXCHANGE_TIMEOUT_MS },
        (incoming) => {
          incoming.resume()
          incoming.on('error', () => undefined)
          if (!REDIRECTS.has(incoming.statusCode ?? 0)) {
            resolve(null)
            return
          }
          const minted = setCookieList(incoming.headers).find(
            (raw) => isDshAuthSetCookie(raw) && !isCookieDeletion(raw),
          )
          resolve(minted ? cookiePair(minted) : null)
        },
      )
      outgoing.on('timeout', () => outgoing.destroy(new Error('dsh-im upstream timed out')))
      outgoing.on('error', reject)
    })
  }

  const ensureSession = (session: UpstreamSession, target: URL): Promise<boolean> => {
    if (session.cookie) return Promise.resolve(true)
    if (session.pending) return session.pending
    session.pending = exchangeToken(target, session.token)
      .then((cookie) => {
        if (cookie) session.cookie = cookie
        return cookie !== null
      })
      .finally(() => {
        session.pending = null
      })
    return session.pending
  }

  /** 上游若又发了一枚登录 Cookie（或让它过期），跟着更新托管的那份。 */
  const trackMintedCookies = (session: UpstreamSession | null, minted: string[]): void => {
    if (!session) return
    for (const raw of minted) {
      if (!isDshAuthSetCookie(raw)) continue
      session.cookie = isCookieDeletion(raw) ? null : cookiePair(raw)
    }
  }

  const targetFor = (
    resolved: NonNullable<Awaited<ReturnType<typeof resolveTarget>>>,
    requestUrl: URL,
  ) => {
    const target = new URL(resolved.upstream)
    target.pathname = upstreamPath(requestUrl.pathname, basePath)
    // 启动 token 只在主进程用来换会话；浏览器若自己带了 token 参数一律丢弃（其余查询参数按字节保留）。
    target.search = stripTokenParam(requestUrl.search)
    target.hash = ''
    return target
  }

  const handleRequest: DshImProxy['handleRequest'] = async (req, res) => {
    const requestUrl = parseRequestUrl(req)
    if (!requestUrl) {
      sendError(res, 400, 'bad request target', securityHeaders)
      return true
    }
    if (!matchesPrefix(requestUrl.pathname, basePath)) return false
    if (req.headers.origin) {
      if (!trustedOrigin(req.headers.origin, requestUrl, options.allowedOrigins)) {
        sendError(res, 403, 'dsh-im cross-origin request blocked', securityHeaders)
        return true
      }
    }

    try {
      const resolved = await resolveTarget()
      if (!resolved) {
        sendError(res, 503, 'dsh-im host is not ready', securityHeaders)
        return true
      }
      const method = req.method ?? 'GET'
      const target = targetFor(resolved, requestUrl)
      const session = sessionFor(target, resolved.upstream)
      const isIndex = target.pathname === '/'
      const forward = async (): Promise<http.IncomingMessage> => {
        if (session && !(await ensureSession(session, target))) throw new DshImSessionError()
        const headers = rewriteRequestHeaders(
          req.headers,
          target,
          requestUrl,
          basePath,
          externalBasePath,
          session?.cookie ?? null,
        )
        return requestOnce(method, target, headers, req)
      }

      let incoming = await forward()
      // 上游不认这枚会话 Cookie（签名密钥换了 / 已过期）：作废它。没有请求体的请求
      // 当场重新换一次再试；带请求体的不能再读一遍请求体，把 401 原样交还页面。
      if (incoming.statusCode === 401 && session?.cookie) {
        incoming.resume()
        session.cookie = null
        if (method === 'GET' || method === 'HEAD') incoming = await forward()
      }
      // 面板入口拿不到会话时给一句稳定的可读错误，面板据此提示重试（重试会重启宿主）。
      if (incoming.statusCode === 401 && isIndex) {
        incoming.resume()
        if (session) session.cookie = null
        throw new DshImSessionError()
      }

      const status = incoming.statusCode ?? 502
      const minted = setCookieList(incoming.headers)
      trackMintedCookies(session, minted)
      const encrypted = Boolean((req.socket as { encrypted?: boolean }).encrypted)
      const headersOut: http.OutgoingHttpHeaders = {
        ...responseHeaders(
          incoming.headers,
          minted.filter((raw) => !isDshAuthSetCookie(raw)),
          basePath,
          !encrypted,
          externalBasePath,
        ),
        ...securityHeaders,
      }
      const stale = staleDshAuthCookies(req.headers.cookie, basePath, externalBasePath)
      if (stale.length) {
        headersOut['set-cookie'] = [
          ...((headersOut['set-cookie'] as string[] | undefined) ?? []),
          ...stale,
        ]
      }

      if (!REDIRECTS.has(status)) {
        res.writeHead(status, headersOut)
        incoming.on('error', () => res.destroy())
        incoming.pipe(res)
        return true
      }
      const location = incoming.headers.location
      incoming.resume()
      if (!location) {
        sendError(res, 502, 'dsh-im redirect has no location', securityHeaders)
        return true
      }
      const mapped = mappedRedirect(location, target, basePath, externalBasePath)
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
        sendError(res, 403, 'dsh-im cross-origin redirect blocked', securityHeaders)
        return true
      }
      // 把重定向返回浏览器；上游随之种下的登录 Cookie 已经留在主进程，不随响应下发。
      delete headersOut.location
      res.writeHead(status || 302, {
        ...headersOut,
        Location: mapped,
      })
      res.end()
      return true
    } catch (err) {
      sendError(
        res,
        502,
        err instanceof Error ? err.message : 'dsh-im proxy failed',
        securityHeaders,
      )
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
      const target = targetFor(resolved, requestUrl)
      const session = sessionFor(target, resolved.upstream)
      if (session && !(await ensureSession(session, target))) {
        socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
        return true
      }
      const headers = rewriteRequestHeaders(
        req.headers,
        target,
        requestUrl,
        basePath,
        externalBasePath,
        session?.cookie ?? null,
      )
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
    close: () => sessions.clear(),
  }
}
